use super::macos_parse::{parse_macos_mtu, pmtu_probe_finding};
use super::parse::{
    analyze_findings_and_score, build_5ghz_congestion, parse_macos_airport_output, parse_macos_ping_output,
    parse_macos_service_order, parse_network_quality_json,
};
use super::tune::run_status;
use super::*;
use crate::models::{WifiFixStep, WifiRadioInfo};

fn wifi_interface(radio: &WifiRadioInfo) -> Option<&str> {
    let number = radio.interface.strip_prefix("en")?;
    (radio.connected && !number.is_empty() && number.bytes().all(|c| c.is_ascii_digit()))
        .then_some(radio.interface.as_str())
}

fn wifi_gateway(route: &str, device: &str) -> Option<String> {
    let field = |key: &str| {
        route
            .lines()
            .find_map(|line| line.trim().strip_prefix(key).map(str::trim))
    };
    if field("interface:")? != device {
        return None;
    }
    Some(field("gateway:")?.parse::<std::net::Ipv4Addr>().ok()?.to_string())
}

// 与网关 ICMP 测量保持同一接口。接口丢失时保留未测状态，不借用默认出口。
async fn gateway_tcp_probe(device: &str, target: &str, ports: &[u16], count: u32) -> Option<PingHopStats> {
    let index = crate::platform::uplink::interface_index(device)?;
    let ip = target.parse().ok()?;
    collect_tcp_samples("gateway", "路由器网关", target, ports, count, |port| {
        crate::platform::uplink::tcping_bound(ip, port, index, Duration::from_millis(1200))
    })
    .await
}

fn missing_baseline(radio: &WifiRadioInfo, hops: &[PingHopStats]) -> Option<&'static str> {
    if wifi_interface(radio).is_none() || radio.channel.is_none() || radio.rssi_dbm.is_none() {
        Some("未测得完整的 Wi-Fi 信号，请确认已连接无线网络。")
    } else if !hops
        .iter()
        .any(|h| h.key == "gateway" && h.sent > 0 && h.received > 0 && h.avg_ms.is_some())
    {
        Some("未测得 Wi-Fi 网关延迟，请检查网络连接和本地网络权限。")
    } else {
        None
    }
}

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
        "正在读取无线协议、信道、频宽、信噪比和周边网络…",
    );
    let airport_out = run_cmd("/usr/sbin/system_profiler", &["SPAirPortDataType"], 12)
        .await
        .unwrap_or_default();
    let (radio, neighbors) = parse_macos_airport_output(&airport_out);
    let radio_summary = match (wifi_interface(&radio), radio.channel) {
        (Some(_), Some(ch)) => format!("{} · 信道 {ch}", radio.band),
        _ => "未确认当前 Wi-Fi 信道".to_string(),
    };

    emit_step(
        &on_progress,
        mode,
        2,
        total_steps,
        32,
        "阶段 2 · 识别路由器网关、网络服务顺序与 TUN",
        format!("{radio_summary}，正在核对无线网关与隧道接口…"),
    );
    // 默认出口可能是以太网或隧道。仅把无线接口自己的网关算作无线第一跳。
    let gateway_ip = if let Some(device) = wifi_interface(&radio) {
        run_cmd("/sbin/route", &["-n", "get", "-ifscope", device, "default"], 4)
            .await
            .and_then(|route| wifi_gateway(&route, device))
    } else {
        None
    };
    let (router_brand, router_admin_url) = detect_router_info(gateway_ip.as_deref(), wifi_interface(&radio)).await;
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
        "阶段 3 · 探测 Wi-Fi 网关（10 包）",
        format!(
            "网关 {}{} · Wi-Fi 顺位 #{} · TUN {}",
            gateway_ip.as_deref().unwrap_or("--"),
            router_brand.as_deref().map(|b| format!(" ({b})")).unwrap_or_default(),
            wifi_service_rank.map(|r| r.to_string()).unwrap_or_else(|| "--".into()),
            if tun_active { "已检测到" } else { "未检测到" }
        ),
    );
    let mut hops: Vec<PingHopStats> = Vec::with_capacity(3);
    if let Some(gw) = gateway_ip.as_deref() {
        let mut gw_hop = run_cmd(
            "/sbin/ping",
            &["-b", &radio.interface, "-n", "-c", "10", "-i", "0.2", "-W", "1000", gw],
            8,
        )
        .await
        .map(|out| parse_macos_ping_output("gateway", "路由器网关", gw, &out));
        if gw_hop.as_ref().map(|h| h.received == 0).unwrap_or(true) {
            if let Some(tcp_hop) = gateway_tcp_probe(&radio.interface, gw, &[80, 443, 53], 6).await {
                gw_hop = Some(tcp_hop);
            }
        }
        if let Some(h) = gw_hop.filter(|h| h.sent > 0) {
            hops.push(h);
        }
    }

    let gw_summary = hops
        .first()
        .map(|h| {
            format!(
                "网关均值 {}ms · 抖动 ±{}ms，正在串行测国内/海外基准...",
                h.avg_ms.map(|v| format!("{v:.1}")).unwrap_or_else(|| "--".into()),
                h.jitter_ms.map(|v| format!("{v:.1}")).unwrap_or_else(|| "--".into())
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
    if let Some(h) = cn_hop.filter(|h| h.sent > 0) {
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
    if let Some(h) = intl_hop.filter(|h| h.sent > 0) {
        hops.push(h);
    }

    let pmtu_probe = if let Some(iface) = wifi_interface(&radio) {
        detect_macos_pmtu_probe(iface, &hops).await
    } else {
        None
    };

    let mut load_warning = None;
    let bufferbloat = if include_speed_test {
        emit_step(
            &on_progress,
            mode,
            5,
            total_steps,
            86,
            "阶段 5 · Apple networkQuality 吞吐与 Bufferbloat RPM",
            "按系统当前路径依次测量下载和上传，期间可能影响其他应用。",
        );
        let sample = if wifi_interface(&radio).is_some() {
            run_cmd("/usr/bin/networkQuality", &["-s", "-c"], 60)
                .await
                .and_then(|out| parse_network_quality_json(&out))
        } else {
            None
        };
        match sample {
            Some(bb) if bb.interface_name.as_deref() == Some(radio.interface.as_str()) => {
                if bb.rpm.is_none() {
                    load_warning = Some("测速未返回负载响应值。");
                }
                Some(bb)
            }
            Some(_) => {
                load_warning = Some("测速路径未确认为当前 Wi-Fi，结果未计入无线评分。");
                None
            }
            None => {
                load_warning = Some("未测得有效的负载数据。");
                None
            }
        }
    } else {
        None
    };

    let (congestion_5ghz, recommended_channel) = build_5ghz_congestion(&radio, &neighbors);
    let (score, mut attribution_source, mut attribution, mut findings) = analyze_findings_and_score(
        &radio,
        &congestion_5ghz,
        recommended_channel.as_deref(),
        wifi_service_rank,
        &hops,
        bufferbloat.as_ref(),
        vps_rtt_ms,
    );
    if let Some((iface, active_mtu)) = pmtu_probe {
        findings.retain(|f| f.code != "ALL_OPTIMAL");
        findings.insert(0, pmtu_probe_finding(&iface, active_mtu));
        if attribution_source == "optimal" {
            attribution_source = "unknown".into();
            attribution = "较大的探测包未收到回应，建议复测路径 MTU".into();
        }
    }

    let missing = missing_baseline(&radio, &hops);
    let score = if missing.is_some() {
        findings.retain(|f| f.code != "ALL_OPTIMAL");
        attribution_source = "unknown".into();
        attribution = "样本不足，暂不评分".into();
        None
    } else {
        Some(score)
    };
    let warnings: Vec<_> = [missing, load_warning].into_iter().flatten().collect();
    emit_step(
        &on_progress,
        mode,
        total_steps,
        total_steps,
        100,
        "严格串行体检完成",
        score.map_or_else(
            || "样本不足，暂不评分".to_string(),
            |value| format!("综合评分 {value}/100"),
        ),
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
        error: (!warnings.is_empty()).then(|| warnings.join(" ")),
    }
}

fn probe_target(hops: &[PingHopStats]) -> Option<std::net::Ipv4Addr> {
    let host = &hops.iter().find(|h| h.key == "cn_dns" && h.received > 0)?.target;
    host.parse().ok().or_else(|| host.parse::<std::net::SocketAddrV4>().ok().map(|addr| *addr.ip()))
}

async fn detect_macos_pmtu_probe(iface: &str, hops: &[PingHopStats]) -> Option<(String, u16)> {
    // 始终复用本轮成功的基准目标，同样处理 TCP 备用测量返回的地址及端口。
    let target = probe_target(hops)?.to_string();
    let active_mtu = run_cmd("/usr/sbin/networksetup", &["-getMTU", iface], 3)
        .await
        .and_then(|out| parse_macos_mtu(&out))?;
    if active_mtu < 1450 {
        return None;
    }
    let probe = async |size: &str| {
        let out = run_cmd(
            "/sbin/ping",
            &["-b", iface, "-n", "-c", "2", "-i", "0.2", "-W", "1000", "-D", "-s", size, &target],
            4,
        )
        .await?;
        let sample = parse_macos_ping_output("pmtu", "", &target, &out);
        (sample.sent == 2).then_some(sample.received)
    };
    if probe("1372").await? == 0 {
        return None;
    }
    let large_lost = probe("1400").await? == 0;
    large_lost.then(|| (iface.to_string(), active_mtu))
}

fn sanitize_service_name(name: &str) -> Option<&str> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return None;
    }
    if trimmed.chars().all(|c| {
        c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.' | '/' | '(' | ')' | '\'' | ',' | '+' | '&')
    }) {
        Some(trimmed)
    } else {
        None
    }
}

pub(super) async fn run_prioritize_wifi_macos(_mihomo_tun_hint: bool) -> WifiFixStep {
    let Some(order_out) = run_cmd("/usr/sbin/networksetup", &["-listnetworkserviceorder"], 5).await else {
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
            let shell_cmd = format!("/usr/sbin/networksetup -ordernetworkservices {}", quoted.join(" "));
            let apple_script = format!(
                "do shell script \"{}\" with administrator privileges",
                shell_cmd.replace('\\', "\\\\").replace('"', "\\\"")
            );
            run_status("/usr/bin/osascript", &["-e", &apple_script], 60).await
        } else {
            false
        }
    };

    if final_ok {
        let verified = run_cmd("/usr/sbin/networksetup", &["-listnetworkserviceorder"], 5)
            .await
            .is_some_and(|order| parse_macos_service_order(&order).1 == Some(1));
        if !verified {
            return WifiFixStep {
                title: "Wi-Fi 网络服务优先级置顶".into(),
                status: "failed".into(),
                detail: "未能确认 Wi-Fi 已排在首位，请核对网络服务顺序".into(),
            };
        }
        WifiFixStep {
            title: "Wi-Fi 网络服务优先级置顶".to_string(),
            status: "applied".to_string(),
            detail: format!("Wi-Fi 已从第 {} 位提升至第 1 位", index + 1),
        }
    } else {
        WifiFixStep {
            title: "Wi-Fi 网络服务优先级置顶".to_string(),
            status: "failed".to_string(),
            detail: "已取消管理员授权或系统拒绝修改，可稍后重试".to_string(),
        }
    }
}

pub(super) async fn run_reconnect_5ghz_macos(force: bool) -> (WifiFixStep, Option<String>, Option<u32>) {
    let airport_before = run_cmd("/usr/sbin/system_profiler", &["SPAirPortDataType"], 10)
        .await
        .unwrap_or_default();
    let (radio_before, _) = parse_macos_airport_output(&airport_before);

    if !force && (radio_before.band == "5GHz" || radio_before.band == "6GHz") {
        return (
            WifiFixStep {
                title: "Wi-Fi 频段检查".to_string(),
                status: "skipped".to_string(),
                detail: format!(
                    "当前连接 {}（信道 {}{}）",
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

    if wifi_interface(&radio_before).is_none() || radio_before.band != "2.4GHz" {
        return (
            WifiFixStep {
                title: "Wi-Fi 重连".into(),
                status: "failed".into(),
                detail: "当前未确认连接 2.4 GHz，已保留现有接入状态".into(),
            },
            None,
            None,
        );
    }
    let iface = radio_before.interface;
    let recovery = tokio::spawn(async move {
        let off_ok = run_status("/usr/sbin/networksetup", &["-setairportpower", &iface, "off"], 10).await;
        tokio::time::sleep(Duration::from_secs(2)).await;
        for _ in 0..3 {
            if run_status("/usr/sbin/networksetup", &["-setairportpower", &iface, "on"], 10).await {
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
                title: "Wi-Fi 重连".to_string(),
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
        title: "Wi-Fi 重连".to_string(),
        status: if recovered { "applied" } else { "failed" }.to_string(),
        detail: if recovered {
            format!(
                "重连后接入 {}（信道 {}{}）",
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
            "重连后未确认接入 5 GHz 或 6 GHz，请检查当前网络和信道".to_string()
        },
    };
    (step, Some(radio_after.band), radio_after.channel)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn gateway_tcp_never_falls_back_to_the_default_route() {
        let ip = std::net::Ipv4Addr::LOCALHOST;
        let listener = tokio::net::TcpListener::bind((ip, 0)).await.unwrap();
        let ports = [listener.local_addr().unwrap().port()];
        let target = ip.to_string();
        assert!(gateway_tcp_probe("no-such-interface", &target, &ports, 1)
            .await
            .is_none());
        assert!(router_probe_client(None).is_none());
        let stats = gateway_tcp_probe("lo0", &target, &ports, 2).await.unwrap();
        assert_eq!((stats.sent, stats.received), (2, 2));
        assert_eq!(stats.loss_pct, 0.0);
    }

    #[tokio::test]
    async fn gateway_http_observes_redirect_without_contacting_the_destination() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let ip = std::net::Ipv4Addr::LOCALHOST;
        let listener = tokio::net::TcpListener::bind((ip, 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = [0; 1024];
            let mut n = 0;
            while !buf[..n].ends_with(b"\r\n\r\n") {
                let read = socket.read(&mut buf[n..]).await.unwrap();
                assert!(read > 0);
                n += read;
            }
            assert_eq!(&buf[..3], b"GET");
            socket.write_all(b"HTTP/1.1 302 Found\r\nLocation: /redirected\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
        });
        let client = router_probe_client(Some("lo0")).unwrap();
        let response = client.get(format!("http://{addr}/")).send().await.unwrap();
        assert_eq!(response.status().as_u16(), 302);
        server.await.unwrap();
    }

    #[test]
    fn size_probes_reuse_only_a_valid_reachable_baseline() {
        let ip = std::net::Ipv4Addr::LOCALHOST;
        let stats = "2 packets transmitted, 2 packets received";
        let sample = |key, target: &str| parse_macos_ping_output(key, "", target, stats);
        assert_eq!(probe_target(&[sample("cn_dns", &ip.to_string())]), Some(ip));
        assert_eq!(probe_target(&[sample("cn_dns", &format!("{ip}:443"))]), Some(ip));
        assert!(probe_target(&[sample("gateway", &ip.to_string())]).is_none());
        assert!(probe_target(&[sample("cn_dns", "invalid")]).is_none());
        let mut failed = sample("cn_dns", &ip.to_string());
        failed.received = 0;
        assert!(probe_target(&[failed]).is_none());
    }

    #[test]
    fn route_must_belong_to_the_current_wifi_interface() {
        let route = "gateway: 192.0.2.1\ninterface: en7";
        assert!(wifi_gateway(route, "en7").is_some());
        assert!(wifi_gateway(route, "en0").is_none());
        assert!(wifi_gateway("gateway: link#11\ninterface: en7", "en7").is_none());
        let radio = WifiRadioInfo {
            interface: "en7".into(),
            ..Default::default()
        };
        assert!(wifi_interface(&radio).is_none());
        assert!(wifi_interface(&WifiRadioInfo {
            connected: true,
            interface: "utun1".into(),
            ..radio
        })
        .is_none());
    }

    #[test]
    fn missing_radio_or_gateway_does_not_produce_a_perfect_score() {
        let hop = parse_macos_ping_output("gateway", "test", "", "10 packets transmitted, 10 packets received, 0.0% packet loss\nround-trip min/avg/max/stddev = 1/2/3/1 ms");
        assert!(missing_baseline(&WifiRadioInfo::default(), std::slice::from_ref(&hop)).is_some());
        let radio = WifiRadioInfo {
            interface: "en0".into(),
            connected: true,
            channel: Some(11),
            rssi_dbm: Some(-50),
            ..Default::default()
        };
        assert!(missing_baseline(&radio, &[]).is_some());
        assert!(missing_baseline(&radio, &[hop]).is_none());
    }
}
