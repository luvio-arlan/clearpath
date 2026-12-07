use super::{parse::*, speedtest, windows_wlan as wlan, *};
use crate::{
    models::{WifiFinding, WifiFixStep},
    platform::uplink::{is_virtual_tunnel_adapter, network},
};

async fn ping(
    key: &str,
    label: &str,
    host: &str,
    ports: &[u16],
    tcp_only: bool,
) -> Option<PingHopStats> {
    let icmp = if tcp_only {
        None
    } else {
        run_cmd("ping", &["-4", "-n", "8", "-w", "1000", host], 12)
            .await
            .map(|text| parse_windows_ping_output(key, label, host, &text, 8))
    };
    if icmp.as_ref().is_some_and(|hop| hop.received > 0) {
        return icmp;
    }
    serial_tcp_probe(key, label, host, ports, 6).await.or(icmp)
}

pub(super) async fn run_windows_diag<F: Fn(WifiDiagProgress)>(
    include_speed_test: bool,
    vps_rtt_ms: Option<f64>,
    _hint: bool,
    on_progress: F,
) -> LocalWifiReport {
    let (mode, total) = if include_speed_test {
        ("deep", 5)
    } else {
        ("quick", 4)
    };
    let progress = |step, pct, label, detail: &str| {
        emit_step(&on_progress, mode, step, total, pct, label, detail)
    };
    progress(
        1,
        12,
        "阶段 1 · Wi-Fi 射频扫描",
        "正在读取当前 WLAN 与邻近基站",
    );
    let net = network().await;
    let wifi_route = net.as_ref().ok().and_then(|net| {
        net.route.and_then(|(index, _)| {
            net.adapters
                .iter()
                .any(|a| a.wifi && a.index == index)
                .then_some(index)
        })
    });
    let scan = wlan::scan(true, wifi_route).await;
    let mut error = scan.as_ref().err().cloned();
    let scan = scan.unwrap_or_default();
    let radio = scan.radio;
    progress(
        2,
        32,
        "阶段 2 · 物理网关与 TUN",
        &format!(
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
            scan.neighbors.iter().filter(|n| n.band == "5GHz").count()
        ),
    );
    if let Err(e) = &net {
        error = match error {
            Some(prev) => Some(format!("{prev}; {e}")),
            None => Some(e.clone()),
        };
    }
    let net = net.unwrap_or_default();
    let speed_interface = if net.tun_active {
        Some("Mihomo TUN".into())
    } else {
        net.route.and_then(|(index, _)| {
            net.adapters
                .iter()
                .find(|a| a.index == index)
                .map(|a| &a.alias)
                .cloned()
        })
    };
    let tun_active = net.tun_active;
    let gateway_ip = net.route.map(|(_, ip)| ip.to_string());
    let adapters = net
        .adapters
        .into_iter()
        .map(|a| (a.alias, a.metric, a.wifi, false))
        .collect::<Vec<_>>();
    let (service_order, wifi_service_rank) = rank_windows_adapters(&adapters);
    let (router_brand, router_admin_url) = detect_router_info(gateway_ip.as_deref()).await;
    progress(
        3,
        52,
        "阶段 3 · 网关延迟",
        &format!(
            "网关 {}{} · Wi-Fi 顺位 #{} · TUN {}",
            gateway_ip.as_deref().unwrap_or("--"),
            router_brand
                .as_ref()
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
    let mut hops = Vec::new();
    if let Some(gw) = gateway_ip.as_deref() {
        hops.extend(ping("gateway", "路由器网关", gw, &[80, 443, 53], false).await);
    }
    let gw_summary = hops
        .first()
        .and_then(|h| h.avg_ms.zip(h.jitter_ms))
        .map(|(avg, jitter)| {
            format!("网关均值 {avg:.1}ms · 抖动 ±{jitter:.1}ms，正在串行测国内/海外基准...")
        });
    progress(
        4,
        72,
        "阶段 4 · 国内与海外基准",
        gw_summary
            .as_deref()
            .unwrap_or("正在串行探测国内与海外基准..."),
    );
    hops.extend(ping("cn_dns", "国内基准", "223.5.5.5", &[443, 53], false).await);
    hops.extend(ping("intl_dns", "海外基准", "1.1.1.1", &[443], tun_active).await);
    let bufferbloat = if include_speed_test {
        progress(
            5,
            86,
            "阶段 5 · 满载响应",
            "正在采样空闲、下行与上行负载延迟",
        );
        speedtest::run_cloudflare_bufferbloat_probe(speed_interface).await
    } else {
        None
    };
    let (congestion_5ghz, recommended_channel) = build_5ghz_congestion(&radio, &scan.neighbors);
    let (score, attribution_source, attribution, mut findings) = analyze_findings_and_score(
        &radio,
        &congestion_5ghz,
        recommended_channel.as_deref(),
        wifi_service_rank,
        &hops,
        bufferbloat.as_ref(),
        vps_rtt_ms,
    );
    if scan.denied || error.is_some() {
        findings.retain(|f| f.code != "ALL_OPTIMAL");
    }
    let recommended_channel = if scan.denied {
        None
    } else {
        recommended_channel
    };
    let congestion_5ghz = if scan.denied {
        Vec::new()
    } else {
        congestion_5ghz
    };
    if scan.denied {
        findings.push(WifiFinding {
            severity: "P2".into(),
            code: "WLAN_LOCATION_DENIED".into(),
            title: "邻近信道扫描受限".into(),
            evidence: "Windows 拒绝 WLAN 位置信息访问".into(),
            action: "在设置 → 隐私和安全性 → 位置中允许桌面应用访问位置".into(),
            ai_risk_safe: true,
        });
    }
    progress(
        total,
        100,
        "严格串行体检完成",
        &format!("综合评分 {score}/100 · TUN 零改动"),
    );
    LocalWifiReport {
        checked_at: Utc::now().to_rfc3339(),
        platform: "windows".into(),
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
        error,
    }
}

fn step(title: &str, status: &str, detail: impl Into<String>) -> WifiFixStep {
    WifiFixStep {
        title: title.into(),
        status: status.into(),
        detail: detail.into(),
    }
}

fn elevate_metric(index: u32, target_metric: u32) -> Result<(), String> {
    use std::{
        ffi::OsString,
        os::windows::ffi::{OsStrExt, OsStringExt},
        path::PathBuf,
    };
    use windows_sys::Win32::{
        Foundation::{CloseHandle, WAIT_OBJECT_0},
        System::{
            SystemInformation::GetSystemDirectoryW,
            Threading::{GetExitCodeProcess, WaitForSingleObject},
        },
        UI::{Shell::*, WindowsAndMessaging::SW_HIDE},
    };
    let mut dir = [0u16; 1024];
    let len = unsafe { GetSystemDirectoryW(dir.as_mut_ptr(), dir.len() as u32) } as usize;
    if len == 0 || len >= dir.len() {
        return Err("无法解析 Windows 系统目录".into());
    }
    let exe = PathBuf::from(OsString::from_wide(&dir[..len]))
        .join(r"WindowsPowerShell\v1.0\powershell.exe");
    let file: Vec<_> = exe.as_os_str().encode_wide().chain(Some(0)).collect();
    let verb: Vec<_> = "runas".encode_utf16().chain(Some(0)).collect();
    let command = format!("-NoProfile -NonInteractive -WindowStyle Hidden -Command Set-NetIPInterface -AddressFamily IPv4 -InterfaceIndex {index} -InterfaceMetric {target_metric} -ErrorAction Stop");
    let args: Vec<_> = command.encode_utf16().chain(Some(0)).collect();
    unsafe {
        let mut info: SHELLEXECUTEINFOW = std::mem::zeroed();
        info.cbSize = std::mem::size_of_val(&info) as u32;
        info.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
        info.lpVerb = verb.as_ptr();
        info.lpFile = file.as_ptr();
        info.lpParameters = args.as_ptr();
        info.nShow = SW_HIDE;
        if ShellExecuteExW(&mut info) == 0 {
            const ERROR_CANCELLED: i32 = 1223;
            let err = std::io::Error::last_os_error();
            return Err(if err.raw_os_error() == Some(ERROR_CANCELLED) {
                "已取消管理员授权".into()
            } else {
                err.to_string()
            });
        }
        if info.hProcess.is_null() {
            return Err("无法获取管理员进程句柄".into());
        }
        let mut exit = 1;
        let ok = WaitForSingleObject(info.hProcess, 60_000) == WAIT_OBJECT_0
            && GetExitCodeProcess(info.hProcess, &mut exit) != 0
            && exit == 0;
        CloseHandle(info.hProcess);
        if !ok {
            return Err("管理员操作失败或超时".into());
        }
    }
    Ok(())
}
pub(super) async fn prioritize(_hint: bool) -> WifiFixStep {
    const TITLE: &str = "Wi-Fi 服务优先级";
    let net = match network().await {
        Ok(net) => net,
        Err(e) => return step(TITLE, "failed", e),
    };
    let Some(a) = net
        .adapters
        .iter()
        .filter(|a| a.wifi)
        .min_by_key(|a| (a.metric, &a.alias))
    else {
        return step(TITLE, "failed", "未找到活动的物理 Wi-Fi 网卡");
    };
    if net.route.is_some_and(|(index, _)| index == a.index)
        && net
            .adapters
            .iter()
            .all(|other| other.wifi || (other.metric, &other.alias) >= (a.metric, &a.alias))
    {
        return step(TITLE, "skipped", "Wi-Fi 已排第 1 位");
    }
    if a.alias.is_empty()
        || a.alias.chars().count() > 64
        || !a
            .alias
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '(' | ')' | '.' | '#'))
        || is_virtual_tunnel_adapter(&a.alias, "")
    {
        return step(TITLE, "failed", "网卡身份校验失败");
    }
    let min_other = net
        .adapters
        .iter()
        .filter(|other| !other.wifi)
        .map(|other| other.metric)
        .min()
        .unwrap_or(10);
    let target_metric = min_other.saturating_sub(1).clamp(1, 5);
    let index = a.index;
    let elevated = tokio::task::spawn_blocking(move || elevate_metric(index, target_metric))
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
    // Judge by the routing table, not the elevated process: a UAC/PowerShell timeout can still
    // have applied the metric, and a "successful" exit can still leave Wi-Fi behind a VPN.
    match network().await {
        Ok(after)
            if (!net.tun_active || after.tun_active)
                && after.route.is_some_and(|(selected, _)| selected == index)
                && after
                    .adapters
                    .iter()
                    .find(|a| a.index == index)
                    .is_some_and(|a| {
                        a.metric == target_metric
                            && after.adapters.iter().all(|b| {
                                b.wifi
                                    || b.metric > a.metric
                                    || (b.metric == a.metric && target_metric == 1)
                                    || (b.metric == a.metric && b.alias >= a.alias)
                            })
                    }) =>
        {
            step(TITLE, "applied", "Wi-Fi 已置顶并核验隧道状态")
        }
        _ => step(
            TITLE,
            "failed",
            elevated
                .err()
                .unwrap_or_else(|| "未能确认 Wi-Fi 顺位或 TUN 状态".into()),
        ),
    }
}
/// Up to ~15 s after `WlanConnect` (2 s disconnect pause included in `wlan::cycle`).
const RECONNECT_POLLS: u32 = 13;

pub(super) async fn reconnect(force: bool) -> (WifiFixStep, Option<String>, Option<u32>) {
    const TITLE: &str = "5GHz 安全重连";
    let result = async {
        let (index, _) = network().await?.route.ok_or("未找到物理默认路由")?;
        let before = wlan::scan(false, Some(index)).await?;
        if !force && matches!(before.radio.band.as_str(), "5GHz" | "6GHz") {
            return Ok((
                step(TITLE, "skipped", "已连接高频段"),
                Some(before.radio.band),
                before.radio.channel,
            ));
        }
        wlan::cycle(
            before
                .profile
                .ok_or("无法读取当前 WLAN 配置，请检查位置权限")?,
        )
        .await?;
        // Re-association + DHCP can take well over 6 s (WPA3/enterprise): poll instead of
        // judging after a fixed delay, so a slow-but-successful reconnect is not reported failed.
        let mut after = wlan::scan(false, Some(index)).await?.radio;
        for _ in 0..RECONNECT_POLLS {
            if after.connected && matches!(after.band.as_str(), "5GHz" | "6GHz") {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            after = wlan::scan(false, Some(index)).await?.radio;
        }
        let recovered = after.connected
            && matches!(after.band.as_str(), "5GHz" | "6GHz")
            && network()
                .await?
                .route
                .is_some_and(|(selected, _)| selected == index);
        Ok::<_, String>((
            step(
                TITLE,
                if recovered { "applied" } else { "failed" },
                if recovered {
                    format!("已拉回 {}（信道 {}{}）", after.band,
                        after.channel.map(|c| c.to_string()).unwrap_or_else(|| "--".into()),
                        after.channel_width_mhz.map(|w| format!(", {w}MHz")).unwrap_or_default())
                } else {
                    format!("重连后仍为 {}（若刚切换 DFS 请等待满 60–90s 雷达检测，或在路由器关闭双频合一）", after.band)
                },
            ),
            Some(after.band),
            after.channel,
        ))
    }
    .await;
    result.unwrap_or_else(|e| (step(TITLE, "failed", e), None, None))
}
