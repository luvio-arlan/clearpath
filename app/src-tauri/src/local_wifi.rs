//! Strictly serial local Wi-Fi & first-hop diagnostics, live stage progress, router fingerprinting,
//! and genuine AI-risk-zero automated tuning.
//!
//! Design invariants:
//! - Never run ping / RF scan / throughput tests concurrently.
//! - Never touch proxy TUN interfaces, proxy routing rules, WAN settings, or system DNS under TUN.
//! - Zero blocking `std::fs::` calls; all external OS CLIs run via `tokio::process::Command` with timeouts.

use crate::models::{LocalWifiReport, PingHopStats, WifiDiagProgress};
use crate::wifi_parse::{
    analyze_findings_and_score, build_5ghz_congestion, parse_macos_airport_output,
    parse_macos_ping_output, parse_macos_service_order, parse_network_quality_json,
};
#[cfg(target_os = "windows")]
use crate::models::{BufferbloatStats, WifiRadioInfo};
#[cfg(target_os = "windows")]
use crate::wifi_parse::{is_dfs_channel, round1, NeighborAp};
use chrono::Utc;
use reqwest::Client;
use std::net::IpAddr;
use std::sync::OnceLock;
use std::time::Duration;
use tokio::process::Command;

static ROUTER_PROBE_CLIENT: OnceLock<Client> = OnceLock::new();

fn router_probe_client() -> Option<&'static Client> {
    if ROUTER_PROBE_CLIENT.get().is_none() {
        if let Ok(c) = Client::builder()
            .no_proxy()
            .danger_accept_invalid_certs(true)
            .redirect(reqwest::redirect::Policy::limited(2))
            .timeout(Duration::from_millis(1400))
            .connect_timeout(Duration::from_millis(900))
            .build()
        {
            let _ = ROUTER_PROBE_CLIENT.set(c);
        }
    }
    ROUTER_PROBE_CLIENT.get()
}

pub(crate) fn emit_step<F>(
    on_progress: &F,
    mode: &str,
    step_index: u8,
    total_steps: u8,
    percent: u8,
    stage_label: impl Into<String>,
    detail: impl Into<String>,
) where
    F: Fn(WifiDiagProgress),
{
    on_progress(WifiDiagProgress {
        running: percent < 100,
        mode: mode.to_string(),
        step_index,
        total_steps,
        percent,
        stage_label: stage_label.into(),
        detail: detail.into(),
    });
}

pub(crate) async fn run_cmd(program: &str, args: &[&str], timeout_secs: u64) -> Option<String> {
    let fut = Command::new(program).args(args).output();
    let out = tokio::time::timeout(Duration::from_secs(timeout_secs), fut)
        .await
        .ok()?
        .ok()?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    if !stdout.trim().is_empty() {
        Some(stdout)
    } else if out.status.success() {
        Some(String::new())
    } else {
        None
    }
}

fn is_private_lan_ip(ip: &str) -> bool {
    match ip.parse::<IpAddr>() {
        Ok(IpAddr::V4(v4)) => v4.is_private() || v4.is_link_local(),
        _ => false,
    }
}

pub(crate) fn classify_router_brand(gateway_ip: &str, fingerprint: &str) -> Option<String> {
    let lower = fingerprint.to_ascii_lowercase();
    if lower.contains("tenda") || lower.contains("腾达") || lower.contains("tendawifi") {
        Some("Tenda (腾达)".to_string())
    } else if lower.contains("miwifi") || lower.contains("xiaomi") || lower.contains("redmi") || lower.contains("小米") {
        Some("Xiaomi / Redmi (小米)".to_string())
    } else if lower.contains("tp-link") || lower.contains("tplink") || lower.contains("mercury") || lower.contains("fast") {
        Some("TP-Link / 水星".to_string())
    } else if lower.contains("asus") || lower.contains("merlin") || lower.contains("华硕") {
        Some("ASUS / Merlin (华硕)".to_string())
    } else if lower.contains("openwrt") || lower.contains("immortalwrt") || lower.contains("luci") {
        Some("OpenWrt / LuCI".to_string())
    } else if lower.contains("huawei") || lower.contains("hilink") || lower.contains("honor") || lower.contains("华为") {
        Some("Huawei / Honor (华为)".to_string())
    } else if lower.contains("ubiquiti") || lower.contains("unifi") {
        Some("Ubiquiti UniFi".to_string())
    } else if gateway_ip == "192.168.31.1" {
        Some("Xiaomi / Redmi (小米)".to_string())
    } else if gateway_ip == "192.168.50.1" {
        Some("ASUS / Merlin (华硕)".to_string())
    } else {
        None
    }
}

async fn detect_router_info(gateway_ip: Option<&str>) -> (Option<String>, Option<String>) {
    let Some(gw) = gateway_ip.filter(|ip| is_private_lan_ip(ip)) else {
        return (None, None);
    };
    let admin_url = format!("http://{gw}");
    let mut fp = String::new();
    if let Some(client) = router_probe_client() {
        if let Ok(resp) = client.get(&admin_url).send().await {
            if let Some(srv) = resp.headers().get("server").and_then(|v| v.to_str().ok()) {
                fp.push_str(srv);
                fp.push(' ');
            }
            if let Ok(body) = resp.text().await {
                let sample: String = body.chars().take(2400).collect();
                fp.push_str(&sample);
            }
        }
    }
    let brand = classify_router_brand(gw, &fp);
    (brand, Some(admin_url))
}

pub(crate) async fn check_tun_active(mihomo_tun_hint: bool) -> bool {
    #[cfg(target_os = "macos")]
    {
        if mihomo_tun_hint {
            return true;
        }
        let Some(out) = run_cmd("/sbin/ifconfig", &[], 4).await else {
            return false;
        };
        let mut in_utun = false;
        for line in out.lines() {
            if !line.starts_with('\t') && !line.starts_with(' ') {
                in_utun = line.starts_with("utun") && line.contains("UP");
            } else if in_utun && (line.contains("inet 198.18.") || line.contains("inet 198.19.")) {
                return true;
            }
        }
        false
    }
    #[cfg(not(target_os = "macos"))]
    {
        mihomo_tun_hint
    }
}

#[cfg(target_os = "macos")]
async fn run_macos_diag<F>(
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

    // Stage 1: RF + 5GHz neighbor scan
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

    // Stage 2: Default gateway + router brand + service priority + TUN check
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
            radio.channel.map(|c| c.to_string()).unwrap_or_else(|| "--".into()),
            radio.channel_width_mhz.map(|w| format!(" ({w}MHz)")).unwrap_or_default(),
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

    // Stage 3: Strictly serial gateway ping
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
            if tun_active { "在线受保护" } else { "未启用" }
        ),
    );
    let mut hops: Vec<PingHopStats> = Vec::with_capacity(3);
    if let Some(gw) = gateway_ip.as_deref() {
        if let Some(out) =
            run_cmd("/sbin/ping", &["-c", "15", "-i", "0.15", "-W", "1000", gw], 8).await
        {
            hops.push(parse_macos_ping_output("gateway", "路由器网关", gw, &out));
        }
    }

    // Stage 4: Strictly serial domestic + overseas reference pings
    let gw_summary = hops
        .first()
        .map(|h| {
            format!(
                "网关均值 {}ms · 抖动 ±{}ms，正在串行测国内/海外基准...",
                h.avg_ms.map(|v| format!("{v:.1}")).unwrap_or_else(|| "--".into()),
                h.jitter_ms.map(|v| format!("{v:.1}")).unwrap_or_else(|| "--".into())
            )
        })
        .unwrap_or_else(|| "正在串行 Ping 223.5.5.5 与 1.1.1.1...".to_string());
    emit_step(
        &on_progress,
        mode,
        4,
        total_steps,
        if include_speed_test { 70 } else { 82 },
        "阶段 4 · 严格串行 Ping 国内与海外基准",
        gw_summary,
    );
    for (key, label, target) in [
        ("cn_dns", "国内基准 (223.5.5.5)", "223.5.5.5"),
        ("intl_dns", "海外基准 (1.1.1.1)", "1.1.1.1"),
    ] {
        if let Some(out) =
            run_cmd("/sbin/ping", &["-c", "10", "-i", "0.15", "-W", "1000", target], 8).await
        {
            hops.push(parse_macos_ping_output(key, label, target, &out));
        }
    }

    // Stage 5: Optional serial Bufferbloat / RPM test via Apple native `networkQuality -c`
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
    let (score, attribution_source, attribution, findings) = analyze_findings_and_score(
        &radio,
        &congestion_5ghz,
        recommended_channel.as_deref(),
        wifi_service_rank,
        &hops,
        bufferbloat.as_ref(),
        vps_rtt_ms,
    );

    emit_step(
        &on_progress,
        mode,
        total_steps,
        total_steps,
        100,
        "严格串行体检完成",
        format!("综合评分 {score}/100 · AI 风控 TUN 零改动"),
    );

    LocalWifiReport {
        checked_at: Utc::now().to_rfc3339(),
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

#[cfg(target_os = "windows")]
async fn run_windows_diag<F>(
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

    emit_step(&on_progress, mode, 1, total_steps, 15, "阶段 1 · 扫描 Wi-Fi 射频与周边信道", "正在执行 netsh wlan 只读采样...");
    let iface_out = run_cmd("netsh", &["wlan", "show", "interfaces"], 8).await.unwrap_or_default();
    let mut radio = WifiRadioInfo { interface: "WLAN".to_string(), band: "unknown".to_string(), ..Default::default() };
    for line in iface_out.lines() {
        let Some((k, v)) = line.split_once(':') else { continue };
        let key = k.trim().to_ascii_lowercase();
        let val = v.trim();
        if key == "state" || key == "状态" {
            radio.connected = val.to_ascii_lowercase().contains("connected") || val.contains("已连接");
        } else if key.contains("radio type") || key.contains("无线电类型") {
            radio.phy_mode = Some(val.to_string());
        } else if key == "channel" || key == "信道" {
            if let Ok(ch) = val.parse::<u32>() {
                radio.channel = Some(ch);
                radio.band = if ch >= 36 { "5GHz".to_string() } else { "2.4GHz".to_string() };
                radio.is_dfs = is_dfs_channel(&radio.band, radio.channel);
            }
        } else if key.contains("transmit rate") || key.contains("传输速率") {
            radio.tx_rate_mbps = val.split_whitespace().next().and_then(|n| n.parse::<f64>().ok());
        } else if key == "signal" || key == "信号" {
            if let Ok(pct) = val.trim_end_matches('%').trim().parse::<i32>() {
                let rssi = (pct / 2) - 100;
                radio.rssi_dbm = Some(rssi);
                radio.noise_dbm = Some(-95);
                radio.snr_db = Some(rssi + 95);
            }
        }
    }

    let bssid_out = run_cmd("netsh", &["wlan", "show", "networks", "mode=bssid"], 8).await.unwrap_or_default();
    let mut neighbors: Vec<NeighborAp> = Vec::new();
    for line in bssid_out.lines() {
        let Some((k, v)) = line.split_once(':') else { continue };
        let key = k.trim().to_ascii_lowercase();
        if key == "channel" || key == "信道" {
            if let Ok(ch) = v.trim().parse::<u32>() {
                neighbors.push(NeighborAp { channel: ch, band: if ch >= 36 { "5GHz".into() } else { "2.4GHz".into() }, rssi_dbm: None });
            }
        }
    }

    emit_step(&on_progress, mode, 2, total_steps, 36, "阶段 2 · 识别路由器网关与品牌", "正在读取默认路由与路由器型号...");
    let gw_out = run_cmd(
        "powershell",
        &["-NoProfile", "-Command", "(Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric | Select-Object -First 1).NextHop"],
        6,
    ).await.unwrap_or_default();
    let gateway_ip = gw_out.lines().next().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let (router_brand, router_admin_url) = detect_router_info(gateway_ip.as_deref()).await;

    emit_step(&on_progress, mode, 3, total_steps, 58, "阶段 3 · 严格串行 Ping 网关与基准", "逐跳串行采样延迟与丢包...");
    let mut hops: Vec<PingHopStats> = Vec::new();
    let mut targets: Vec<(&str, &str, String)> = Vec::new();
    if let Some(gw) = gateway_ip.clone() { targets.push(("gateway", "路由器网关", gw)); }
    targets.push(("cn_dns", "国内基准 (223.5.5.5)", "223.5.5.5".to_string()));
    targets.push(("intl_dns", "海外基准 (1.1.1.1)", "1.1.1.1".to_string()));
    for (key, label, target) in targets {
        if let Some(out) = run_cmd("ping", &["-n", "10", "-w", "1000", &target], 15).await {
            let (mut min_ms, mut max_ms, mut avg_ms, mut loss_pct) = (None, None, None, 0.0);
            for line in out.lines() {
                if let Some(idx) = line.find('%') {
                    if let Some(num) = line[..idx].rsplit(|c: char| !c.is_ascii_digit()).next().and_then(|n| n.parse::<f64>().ok()) {
                        loss_pct = num;
                    }
                }
                if line.contains("Minimum") || line.contains("最短") {
                    let nums: Vec<f64> = line.split(|c: char| !c.is_ascii_digit()).filter_map(|s| if s.is_empty() { None } else { s.parse::<f64>().ok() }).collect();
                    if nums.len() >= 3 { min_ms = Some(nums[0]); max_ms = Some(nums[1]); avg_ms = Some(nums[2]); }
                }
            }
            let jitter_ms = match (min_ms, max_ms) { (Some(lo), Some(hi)) => Some(round1((hi - lo) / 4.0)), _ => None };
            hops.push(PingHopStats { key: key.into(), label: label.into(), target, sent: 10, received: ((100.0 - loss_pct) / 10.0).round() as u32, loss_pct, min_ms, avg_ms, max_ms, jitter_ms });
        }
    }

    let bufferbloat = if include_speed_test {
        emit_step(&on_progress, mode, 5, total_steps, 86, "阶段 5 · 下行吞吐测速", "正在通过 Cloudflare 端点采样吞吐...");
        run_cmd("curl.exe", &["-s", "-w", "%{speed_download} %{time_starttransfer}", "-o", "NUL", "https://speed.cloudflare.com/__down?bytes=25000000"], 25)
            .await
            .and_then(|out| {
                let mut it = out.split_whitespace();
                let bps = it.next()?.parse::<f64>().ok()?;
                let ttfb_s = it.next()?.parse::<f64>().ok()?;
                Some(BufferbloatStats {
                    downlink_mbps: Some(round1((bps * 8.0) / 1_000_000.0)), uplink_mbps: None,
                    idle_latency_ms: Some(round1(ttfb_s * 1000.0)), loaded_latency_ms: None, rpm: None,
                    responsiveness_grade: None, interface_name: Some("WLAN".into()), test_endpoint: Some("speed.cloudflare.com".into()),
                })
            })
    } else { None };

    let (congestion_5ghz, recommended_channel) = build_5ghz_congestion(&radio, &neighbors);
    let (score, attribution_source, attribution, findings) = analyze_findings_and_score(&radio, &congestion_5ghz, recommended_channel.as_deref(), None, &hops, bufferbloat.as_ref(), vps_rtt_ms);
    emit_step(&on_progress, mode, total_steps, total_steps, 100, "严格串行体检完成", format!("综合评分 {score}/100"));

    LocalWifiReport {
        checked_at: Utc::now().to_rfc3339(), platform: "windows".into(), gateway_ip, router_brand, router_admin_url,
        wifi_service_rank: None, service_order: Vec::new(), tun_active: mihomo_tun_hint, radio, congestion_5ghz,
        recommended_channel, hops, bufferbloat, score, attribution, attribution_source, findings, error: None,
    }
}

pub async fn run_serial_wifi_diag<F>(
    include_speed_test: bool,
    vps_rtt_ms: Option<f64>,
    mihomo_tun_hint: bool,
    on_progress: F,
) -> LocalWifiReport
where
    F: Fn(WifiDiagProgress),
{
    #[cfg(target_os = "macos")]
    {
        run_macos_diag(include_speed_test, vps_rtt_ms, mihomo_tun_hint, on_progress).await
    }
    #[cfg(target_os = "windows")]
    {
        run_windows_diag(include_speed_test, vps_rtt_ms, mihomo_tun_hint, on_progress).await
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (include_speed_test, vps_rtt_ms);
        emit_step(&on_progress, "quick", 1, 1, 100, "平台暂不支持", "请参考文档手动排查");
        LocalWifiReport {
            checked_at: Utc::now().to_rfc3339(),
            platform: "other".to_string(),
            gateway_ip: None,
            router_brand: None,
            router_admin_url: None,
            wifi_service_rank: None,
            service_order: Vec::new(),
            tun_active: mihomo_tun_hint,
            radio: crate::models::WifiRadioInfo::default(),
            congestion_5ghz: Vec::new(),
            recommended_channel: None,
            hops: Vec::new(),
            bufferbloat: None,
            score: 0,
            attribution: "当前平台暂未内置本地 Wi-Fi 采集器，请参考 references/wifi-doctor-commands.md。".to_string(),
            attribution_source: "unknown".to_string(),
            findings: Vec::new(),
            error: Some("仅支持 macOS 与 Windows 原生 Wi-Fi 深度体检".to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_common_router_brands() {
        assert_eq!(
            classify_router_brand("192.168.0.1", "<title>Tenda Wireless Router</title>").as_deref(),
            Some("Tenda (腾达)")
        );
        assert_eq!(
            classify_router_brand("192.168.31.1", "<html></html>").as_deref(),
            Some("Xiaomi / Redmi (小米)")
        );
        assert_eq!(
            classify_router_brand("192.168.1.1", "<title>LuCI - OpenWrt</title>").as_deref(),
            Some("OpenWrt / LuCI")
        );
        assert!(is_private_lan_ip("192.168.0.1"));
        assert!(!is_private_lan_ip("8.8.8.8"));
    }
}
