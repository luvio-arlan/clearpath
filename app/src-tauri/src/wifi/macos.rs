use super::macos_parse::{parse_macos_mtu, pmtu_blackhole_finding};
use super::parse::{
    analyze_findings_and_score, build_5ghz_congestion, parse_macos_airport_output,
    parse_macos_ping_output, parse_macos_service_order, parse_network_quality_json,
};
use super::tune::run_status;
use super::*;
use crate::models::WifiFixStep;
pub(super) async fn run_macos_diag<F>(
    include_speed_test: bool,
    vps_rtt_ms: Option<f64>,
    mihomo_tun_hint: bool,
    on_progress: F,
) -> LocalWifiReport
where
    F: Fn(WifiDiagProgress),
{
    let total_steps: u8 = if include_speed_test { 5 } else { 4 };
    let mode = if include_speed_test { "deep" } else { "quick" };

    emit_step(
        &on_progress,
        mode,
        1,
        total_steps,
        12,
        "阶段 1 · 扫描本机 Wi-Fi 射频与周边 5GHz 信道",
        "正在读取 PHY 协议、信道/频宽、信噪比 SNR 及周边同频邻居...",
    );
    let airport_out = run_cmd("/usr/sbin/system_profiler", &["SPAirPortDataType"], 12)
        .await
        .unwrap_or_default();
    let (radio, neighbors) = parse_macos_airport_output(&airport_out);
    let neighbor_5g = neighbors.iter().filter(|n| n.band == "5GHz").count();

    emit_step(
        &on_progress,
        mode,
        2,
        total_steps,
        32,
        "阶段 2 · 识别路由器网关、网卡顺位与 TUN 护盾",
        format!(
            "已识别 {} CH {}{} · 周边 {} 个 5GHz 邻居，正在探测路由器网关与 TUN...",
            radio.band,
            radio
                .channel
                .map(|c| c.to_string())
                .unwrap_or_else(|| "--".into()),
            radio
                .channel_width_mhz
                .map(|w| format!(" ({w}MHz)"))
                .unwrap_or_default(),
            neighbor_5g
        ),
    );
    let route_out = run_cmd("/sbin/route", &["-n", "get", "default"], 4)
        .await
        .unwrap_or_default();
    let gateway_ip = route_out.lines().find_map(|l| {
        l.trim()
            .strip_prefix("gateway:")
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    });
    let (router_brand, router_admin_url) = detect_router_info(gateway_ip.as_deref()).await;
    let order_out = run_cmd("/usr/sbin/networksetup", &["-listnetworkserviceorder"], 4)
        .await
        .unwrap_or_default();
    let (service_order, wifi_service_rank) = parse_macos_service_order(&order_out);
    let tun_active = check_tun_active(mihomo_tun_hint).await;

    emit_step(
        &on_progress,
        mode,
        3,
        total_steps,
        52,
        "阶段 3 · 严格串行 Ping 路由器网关（15 包）",
        format!(
            "网关 {}{} · Wi-Fi 顺位 #{} · TUN {}",
            gateway_ip.as_deref().unwrap_or("--"),
            router_brand
                .as_deref()
                .map(|b| format!(" ({b})"))
                .unwrap_or_default(),
            wifi_service_rank
                .map(|r| r.to_string())
                .unwrap_or_else(|| "--".into()),
            if tun_active {
                "在线受保护"
            } else {
                "未启用"
            }
        ),
    );
    let mut hops: Vec<PingHopStats> = Vec::with_capacity(3);
    if let Some(gw) = gateway_ip.as_deref() {
        let mut gw_hop = run_cmd(
            "/sbin/ping",
            &["-c", "10", "-i", "0.2", "-W", "1000", gw],
            8,
        )
        .await
        .map(|out| parse_macos_ping_output("gateway", "路由器网关", gw, &out));
        if gw_hop.as_ref().map(|h| h.received == 0).unwrap_or(true) {
            if let Some(tcp_hop) =
                serial_tcp_probe("gateway", "路由器网关", gw, &[80, 443, 53], 6).await
            {
                gw_hop = Some(tcp_hop);
            }
        }
        if let Some(h) = gw_hop {
            hops.push(h);
        }
    }

    let gw_summary = hops
        .first()
        .map(|h| {
            format!(
                "网关均值 {}ms · 抖动 ±{}ms，正在串行测国内/海外基准...",
                h.avg_ms
                    .map(|v| format!("{v:.1}"))
                    .unwrap_or_else(|| "--".into()),
                h.jitter_ms
                    .map(|v| format!("{v:.1}"))
                    .unwrap_or_else(|| "--".into())
            )
        })
        .unwrap_or_else(|| "正在串行探测国内与海外基准...".to_string());
    emit_step(
        &on_progress,
        mode,
        4,
        total_steps,
        if include_speed_test { 70 } else { 82 },
        "阶段 4 · 严格串行探测国内与海外基准",
        gw_summary,
    );

    let mut cn_hop = run_cmd(
        "/sbin/ping",
        &["-c", "8", "-i", "0.2", "-W", "1000", "223.5.5.5"],
        7,
    )
    .await
    .map(|out| parse_macos_ping_output("cn_dns", "国内基准", "223.5.5.5", &out));
    if cn_hop.as_ref().map(|h| h.received == 0).unwrap_or(true) {
        if let Some(tcp_hop) =
            serial_tcp_probe("cn_dns", "国内基准", "223.5.5.5", &[443, 53], 6).await
        {
            cn_hop = Some(tcp_hop);
        }
    }
    if let Some(h) = cn_hop {
        hops.push(h);
    }

    let intl_hop = if tun_active {
        serial_tcp_probe("intl_dns", "海外基准", "1.1.1.1", &[443], 6).await
    } else {
        let icmp = run_cmd(
            "/sbin/ping",
            &["-c", "8", "-i", "0.2", "-W", "1000", "1.1.1.1"],
            7,
        )
        .await
        .map(|out| parse_macos_ping_output("intl_dns", "海外基准", "1.1.1.1", &out));
        if icmp.as_ref().map(|h| h.received > 0).unwrap_or(false) {
            icmp
        } else {
            serial_tcp_probe("intl_dns", "海外基准", "1.1.1.1", &[443], 6)
                .await
                .or(icmp)
        }
    };
    if let Some(h) = intl_hop {
        hops.push(h);
    }

    let pmtu_blackhole = detect_macos_pmtu_blackhole(&radio.interface, &hops).await;

    let bufferbloat = if include_speed_test {
        emit_step(
            &on_progress,
            mode,
            5,
            total_steps,
            86,
            "阶段 5 · Apple networkQuality 吞吐与 Bufferbloat RPM",
            "正在满载压测真实上下行带宽与负载响应度（约 12–20 秒，请勿同时跑其他测速）...",
        );
        run_cmd("/usr/bin/networkQuality", &["-c"], 35)
            .await
            .and_then(|out| parse_network_quality_json(&out))
    } else {
        None
    };

    let (congestion_5ghz, recommended_channel) = build_5ghz_congestion(&radio, &neighbors);
    let (mut score, mut attribution_source, mut attribution, mut findings) = analyze_findings_and_score(
        &radio,
        &congestion_5ghz,
        recommended_channel.as_deref(),
        wifi_service_rank,
        &hops,
        bufferbloat.as_ref(),
        vps_rtt_ms,
    );
    if let Some((iface, active_mtu)) = pmtu_blackhole {
        score = score.saturating_sub(18);
        findings.retain(|f| f.code != "ALL_OPTIMAL");
        findings.insert(0, pmtu_blackhole_finding(&iface, active_mtu));
        if attribution_source != "local_wifi" {
            attribution_source = "local_wifi".to_string();
            attribution = "当前接入链路存在 PMTU 黑洞，新建加密连接会等待超时降速，建议对齐网卡 MTU".to_string();
        }
    }

    emit_step(
        &on_progress,
        mode,
        total_steps,
        total_steps,
        100,
        "严格串行体检完成",
        format!("综合评分 {score}/100 · TUN 零改动"),
    );

    LocalWifiReport {
        checked_at: crate::clock::now_rfc3339(),
        platform: "macos".to_string(),
        gateway_ip,
        router_brand,
        router_admin_url,
        wifi_service_rank,
        service_order: service_order.into_iter().take(6).collect(),
        tun_active,
        radio,
        congestion_5ghz,
        recommended_channel,
        hops,
        bufferbloat,
        score,
        attribution,
        attribution_source,
        findings,
        error: None,
    }
}

async fn detect_macos_pmtu_blackhole(iface: &str, hops: &[PingHopStats]) -> Option<(String, u16)> {
    let valid_iface = !iface.is_empty() && iface.chars().all(|c| c.is_ascii_alphanumeric());
    let cn_ok = hops.iter().any(|h| h.key == "cn_dns" && h.received > 0);
    if !valid_iface || !cn_ok {
        return None;
    }
    let active_mtu = run_cmd("/usr/sbin/networksetup", &["-getMTU", iface], 3)
        .await
        .and_then(|out| parse_macos_mtu(&out))?;
    if active_mtu < 1450 {
        return None;
    }
    let small_ok = run_cmd("/sbin/ping", &["-b", iface, "-c", "2", "-i", "0.2", "-W", "1000", "-D", "-s", "1372", "223.5.5.5"], 4)
        .await
        .is_some_and(|out| parse_macos_ping_output("pmtu", "", "223.5.5.5", &out).received > 0);
    if !small_ok {
        return None;
    }
    let large_lost = run_cmd("/sbin/ping", &["-b", iface, "-c", "2", "-i", "0.2", "-W", "1000", "-D", "-s", "1400", "223.5.5.5"], 4)
        .await
        .is_some_and(|out| parse_macos_ping_output("pmtu", "", "223.5.5.5", &out).received == 0);
    large_lost.then(|| (iface.to_string(), active_mtu))
}

fn sanitize_service_name(name: &str) -> Option<&str> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return None;
    }
    if trimmed
        .chars()
        .all(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.' | '/' | '(' | ')' | '\'' | ',' | '+' | '&'))
    {
        Some(trimmed)
    } else {
        None
    }
}

pub(super) async fn run_prioritize_wifi_macos(mihomo_tun_hint: bool) -> WifiFixStep {
    let Some(order_out) = run_cmd("/usr/sbin/networksetup", &["-listnetworkserviceorder"], 5).await
    else {
        return WifiFixStep {
            title: "Wi-Fi 网络服务优先级置顶".to_string(),
            status: "failed".to_string(),
            detail: "无法读取 macOS 网络服务列表".to_string(),
        };
    };
    let (services, rank) = parse_macos_service_order(&order_out);
    if rank == Some(1) {
        return WifiFixStep {
            title: "Wi-Fi 网络服务优先级置顶".to_string(),
            status: "skipped".to_string(),
            detail: "Wi-Fi 已位于第 1 位，无需改动".to_string(),
        };
    }
    let Some(index) = rank.map(|rank| rank as usize - 1) else {
        return WifiFixStep {
            title: "Wi-Fi 网络服务优先级置顶".to_string(),
            status: "failed".to_string(),
            detail: "未在系统服务列表中找到 Wi-Fi".to_string(),
        };
    };

    let mut reordered = services;
    reordered[..=index].rotate_right(1);

    let mut args: Vec<&str> = Vec::with_capacity(reordered.len() + 1);
    args.push("-ordernetworkservices");
    for svc in &reordered {
        args.push(svc.as_str());
    }
    let direct_ok = run_status("/usr/sbin/networksetup", &args, 10).await;

    let final_ok = if direct_ok {
        true
    } else {
        let safe_names: Option<Vec<String>> = reordered
            .iter()
            .map(|s| sanitize_service_name(s).map(|v| format!("'{}'", v.replace('\'', "'\\''"))))
            .collect();
        if let Some(quoted) = safe_names {
            let shell_cmd = format!(
                "/usr/sbin/networksetup -ordernetworkservices {}",
                quoted.join(" ")
            );
            let apple_script = format!(
                "do shell script \"{}\" with administrator privileges",
                shell_cmd.replace('\\', "\\\\").replace('"', "\\\"")
            );
            run_status("/usr/bin/osascript", &["-e", &apple_script], 60).await
        } else {
            false
        }
    };

    let tun_ok = check_tun_active(mihomo_tun_hint).await;
    if final_ok {
        WifiFixStep {
            title: "Wi-Fi 网络服务优先级置顶".to_string(),
            status: "applied".to_string(),
            detail: format!(
                "已从第 {} 位提升至第 1 位（TUN {}）",
                rank.unwrap_or(2),
                if tun_ok { "保持在线" } else { "未开启" }
            ),
        }
    } else {
        WifiFixStep {
            title: "Wi-Fi 网络服务优先级置顶".to_string(),
            status: "failed".to_string(),
            detail: "已取消管理员授权或系统拒绝修改，可稍后重试".to_string(),
        }
    }
}

pub(super) async fn run_reconnect_5ghz_macos(
    force: bool,
) -> (WifiFixStep, Option<String>, Option<u32>) {
    let airport_before = run_cmd("/usr/sbin/system_profiler", &["SPAirPortDataType"], 10)
        .await
        .unwrap_or_default();
    let (radio_before, _) = parse_macos_airport_output(&airport_before);

    if !force && (radio_before.band == "5GHz" || radio_before.band == "6GHz") {
        return (
            WifiFixStep {
                title: "5GHz 高频段回落检查与拉回".to_string(),
                status: "skipped".to_string(),
                detail: format!(
                    "当前已稳定连接 {}（信道 {}{}）",
                    radio_before.band,
                    radio_before
                        .channel
                        .map(|c| c.to_string())
                        .unwrap_or_else(|| "--".into()),
                    radio_before
                        .channel_width_mhz
                        .map(|w| format!(", {w}MHz"))
                        .unwrap_or_default()
                ),
            },
            Some(radio_before.band),
            radio_before.channel,
        );
    }

    let iface = radio_before.interface;
    if iface.is_empty() {
        return (
            WifiFixStep {
                title: "Wi-Fi 重连".into(),
                status: "failed".into(),
                detail: "未识别 Wi-Fi 硬件接口".into(),
            },
            None,
            None,
        );
    }
    let recovery = tokio::spawn(async move {
        let off_ok = run_status(
            "/usr/sbin/networksetup",
            &["-setairportpower", &iface, "off"],
            10,
        )
        .await;
        tokio::time::sleep(Duration::from_secs(2)).await;
        for _ in 0..3 {
            if run_status(
                "/usr/sbin/networksetup",
                &["-setairportpower", &iface, "on"],
                10,
            )
            .await
            {
                return off_ok;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        false
    });
    let on_ok = recovery.await.unwrap_or(false);
    if !on_ok {
        return (
            WifiFixStep {
                title: "5GHz 安全重连拉回".to_string(),
                status: "failed".to_string(),
                detail: "无法确认 Wi-Fi 电源切换，请检查状态栏".to_string(),
            },
            None,
            None,
        );
    }
    tokio::time::sleep(Duration::from_secs(6)).await;
    let airport_after = run_cmd("/usr/sbin/system_profiler", &["SPAirPortDataType"], 10)
        .await
        .unwrap_or_default();
    let (radio_after, _) = parse_macos_airport_output(&airport_after);
    let recovered = radio_after.band == "5GHz" || radio_after.band == "6GHz";
    let step = WifiFixStep {
        title: "5GHz 安全重连拉回".to_string(),
        status: if recovered { "applied" } else { "failed" }.to_string(),
        detail: if recovered {
            format!(
                "已拉回 {}（信道 {}{}）",
                radio_after.band,
                radio_after
                    .channel
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| "--".into()),
                radio_after
                    .channel_width_mhz
                    .map(|w| format!(", {w}MHz"))
                    .unwrap_or_default()
            )
        } else {
            "重连后仍为 2.4GHz（若刚切换 DFS 请等待满 60–90s 雷达检测，或在路由器关闭双频合一）"
                .to_string()
        },
    };
    (step, Some(radio_after.band), radio_after.channel)
}
