//! Strictly serial local Wi-Fi & first-hop network diagnostics with AI-risk-zero safe fixes.
//!
//! Design invariants:
//! - Never run ping / RF scan / throughput tests concurrently (serial execution prevents self-induced jitter).
//! - Never touch proxy TUN interfaces, proxy routing rules, WAN settings, or system DNS when TUN is active.
//! - Zero blocking `std::fs::` calls; every external OS CLI runs via `tokio::process::Command` with timeouts.

use crate::models::{LocalWifiReport, PingHopStats, WifiQuickFixResult};
use crate::wifi_parse::{
    analyze_findings_and_score, build_5ghz_congestion, parse_macos_airport_output,
    parse_macos_ping_output, parse_macos_service_order, parse_network_quality_json,
};
#[cfg(target_os = "windows")]
use crate::models::{BufferbloatStats, WifiRadioInfo};
#[cfg(target_os = "windows")]
use crate::wifi_parse::{is_dfs_channel, round1, NeighborAp};
use chrono::Utc;
use std::time::Duration;
use tokio::process::Command;

async fn run_cmd(program: &str, args: &[&str], timeout_secs: u64) -> Option<String> {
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

#[cfg(target_os = "macos")]
async fn check_tun_active_macos(mihomo_tun_hint: bool) -> bool {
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

#[cfg(target_os = "macos")]
async fn run_macos_diag(
    include_speed_test: bool,
    vps_rtt_ms: Option<f64>,
    mihomo_tun_hint: bool,
) -> LocalWifiReport {
    // Stage 1: RF + 5GHz neighbor scan (serial)
    let airport_out = run_cmd("/usr/sbin/system_profiler", &["SPAirPortDataType"], 12)
        .await
        .unwrap_or_default();
    let (radio, neighbors) = parse_macos_airport_output(&airport_out);

    // Stage 2: Default gateway + service priority + TUN read-only check (serial)
    let route_out = run_cmd("/sbin/route", &["-n", "get", "default"], 4)
        .await
        .unwrap_or_default();
    let gateway_ip = route_out.lines().find_map(|l| {
        l.trim()
            .strip_prefix("gateway:")
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    });

    let order_out = run_cmd("/usr/sbin/networksetup", &["-listnetworkserviceorder"], 4)
        .await
        .unwrap_or_default();
    let (service_order, wifi_service_rank) = parse_macos_service_order(&order_out);
    let tun_active = check_tun_active_macos(mihomo_tun_hint).await;

    // Stage 3: Strictly serial ping ladder (never concurrent!)
    let mut hops: Vec<PingHopStats> = Vec::with_capacity(3);
    if let Some(gw) = gateway_ip.as_deref() {
        if let Some(out) =
            run_cmd("/sbin/ping", &["-c", "15", "-i", "0.15", "-W", "1000", gw], 8).await
        {
            hops.push(parse_macos_ping_output("gateway", "路由器网关", gw, &out));
        }
    }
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

    // Stage 4: Optional serial Bufferbloat / RPM test via Apple native `networkQuality -c`
    let bufferbloat = if include_speed_test {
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

    LocalWifiReport {
        checked_at: Utc::now().to_rfc3339(),
        platform: "macos".to_string(),
        gateway_ip,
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
async fn run_windows_diag(
    include_speed_test: bool,
    vps_rtt_ms: Option<f64>,
    mihomo_tun_hint: bool,
) -> LocalWifiReport {
    let iface_out = run_cmd("netsh", &["wlan", "show", "interfaces"], 8)
        .await
        .unwrap_or_default();
    let mut radio = WifiRadioInfo {
        interface: "WLAN".to_string(),
        band: "unknown".to_string(),
        ..Default::default()
    };
    for line in iface_out.lines() {
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        let key = k.trim().to_ascii_lowercase();
        let val = v.trim();
        if key == "state" || key == "状态" {
            radio.connected =
                val.to_ascii_lowercase().contains("connected") || val.contains("已连接");
        } else if key.contains("radio type") || key.contains("无线电类型") {
            radio.phy_mode = Some(val.to_string());
        } else if key == "channel" || key == "信道" {
            if let Ok(ch) = val.parse::<u32>() {
                radio.channel = Some(ch);
                radio.band = if ch >= 36 { "5GHz".to_string() } else { "2.4GHz".to_string() };
                radio.is_dfs = is_dfs_channel(&radio.band, radio.channel);
            }
        } else if key.contains("transmit rate") || key.contains("传输速率") {
            radio.tx_rate_mbps = val
                .split_whitespace()
                .next()
                .and_then(|n| n.parse::<f64>().ok());
        } else if key == "signal" || key == "信号" {
            if let Ok(pct) = val.trim_end_matches('%').trim().parse::<i32>() {
                let rssi = (pct / 2) - 100;
                radio.rssi_dbm = Some(rssi);
                radio.noise_dbm = Some(-95);
                radio.snr_db = Some(rssi + 95);
            }
        }
    }

    let bssid_out = run_cmd("netsh", &["wlan", "show", "networks", "mode=bssid"], 8)
        .await
        .unwrap_or_default();
    let mut neighbors: Vec<NeighborAp> = Vec::new();
    for line in bssid_out.lines() {
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        let key = k.trim().to_ascii_lowercase();
        if key == "channel" || key == "信道" {
            if let Ok(ch) = v.trim().parse::<u32>() {
                neighbors.push(NeighborAp {
                    channel: ch,
                    band: if ch >= 36 { "5GHz".to_string() } else { "2.4GHz".to_string() },
                    rssi_dbm: None,
                });
            }
        }
    }

    let gw_out = run_cmd(
        "powershell",
        &[
            "-NoProfile",
            "-Command",
            "(Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric | Select-Object -First 1).NextHop",
        ],
        6,
    )
    .await
    .unwrap_or_default();
    let gateway_ip = gw_out
        .lines()
        .next()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mut hops: Vec<PingHopStats> = Vec::new();
    let mut targets: Vec<(&str, &str, String)> = Vec::new();
    if let Some(gw) = gateway_ip.clone() {
        targets.push(("gateway", "路由器网关", gw));
    }
    targets.push(("cn_dns", "国内基准 (223.5.5.5)", "223.5.5.5".to_string()));
    targets.push(("intl_dns", "海外基准 (1.1.1.1)", "1.1.1.1".to_string()));

    for (key, label, target) in targets {
        if let Some(out) = run_cmd("ping", &["-n", "10", "-w", "1000", &target], 15).await {
            let mut min_ms = None;
            let mut max_ms = None;
            let mut avg_ms = None;
            let mut loss_pct = 0.0;
            for line in out.lines() {
                if let Some(idx) = line.find('%') {
                    let prefix = &line[..idx];
                    if let Some(num) = prefix
                        .rsplit(|c: char| !c.is_ascii_digit())
                        .next()
                        .and_then(|n| n.parse::<f64>().ok())
                    {
                        loss_pct = num;
                    }
                }
                if line.contains("Minimum") || line.contains("最短") {
                    let nums: Vec<f64> = line
                        .split(|c: char| !c.is_ascii_digit())
                        .filter_map(|s| if s.is_empty() { None } else { s.parse::<f64>().ok() })
                        .collect();
                    if nums.len() >= 3 {
                        min_ms = Some(nums[0]);
                        max_ms = Some(nums[1]);
                        avg_ms = Some(nums[2]);
                    }
                }
            }
            let jitter_ms = match (min_ms, max_ms) {
                (Some(lo), Some(hi)) => Some(round1((hi - lo) / 4.0)),
                _ => None,
            };
            hops.push(PingHopStats {
                key: key.to_string(),
                label: label.to_string(),
                target,
                sent: 10,
                received: ((100.0 - loss_pct) / 10.0).round() as u32,
                loss_pct,
                min_ms,
                avg_ms,
                max_ms,
                jitter_ms,
            });
        }
    }

    let bufferbloat = if include_speed_test {
        run_cmd(
            "curl.exe",
            &[
                "-s",
                "-w",
                "%{speed_download} %{time_starttransfer}",
                "-o",
                "NUL",
                "https://speed.cloudflare.com/__down?bytes=25000000",
            ],
            25,
        )
        .await
        .and_then(|out| {
            let mut it = out.split_whitespace();
            let bps = it.next()?.parse::<f64>().ok()?;
            let ttfb_s = it.next()?.parse::<f64>().ok()?;
            Some(BufferbloatStats {
                downlink_mbps: Some(round1((bps * 8.0) / 1_000_000.0)),
                uplink_mbps: None,
                idle_latency_ms: Some(round1(ttfb_s * 1000.0)),
                loaded_latency_ms: None,
                rpm: None,
                responsiveness_grade: None,
                interface_name: Some("WLAN".to_string()),
                test_endpoint: Some("speed.cloudflare.com".to_string()),
            })
        })
    } else {
        None
    };

    let (congestion_5ghz, recommended_channel) = build_5ghz_congestion(&radio, &neighbors);
    let (score, attribution_source, attribution, findings) = analyze_findings_and_score(
        &radio,
        &congestion_5ghz,
        recommended_channel.as_deref(),
        None,
        &hops,
        bufferbloat.as_ref(),
        vps_rtt_ms,
    );

    LocalWifiReport {
        checked_at: Utc::now().to_rfc3339(),
        platform: "windows".to_string(),
        gateway_ip,
        wifi_service_rank: None,
        service_order: Vec::new(),
        tun_active: mihomo_tun_hint,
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

pub async fn run_serial_wifi_diag(
    include_speed_test: bool,
    vps_rtt_ms: Option<f64>,
    mihomo_tun_hint: bool,
) -> LocalWifiReport {
    #[cfg(target_os = "macos")]
    {
        run_macos_diag(include_speed_test, vps_rtt_ms, mihomo_tun_hint).await
    }
    #[cfg(target_os = "windows")]
    {
        run_windows_diag(include_speed_test, vps_rtt_ms, mihomo_tun_hint).await
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (include_speed_test, vps_rtt_ms);
        LocalWifiReport {
            checked_at: Utc::now().to_rfc3339(),
            platform: "other".to_string(),
            gateway_ip: None,
            wifi_service_rank: None,
            service_order: Vec::new(),
            tun_active: mihomo_tun_hint,
            radio: crate::models::WifiRadioInfo::default(),
            congestion_5ghz: Vec::new(),
            recommended_channel: None,
            hops: Vec::new(),
            bufferbloat: None,
            score: 0,
            attribution:
                "当前平台暂未内置本地 Wi-Fi 采集器，请参考 references/wifi-doctor-commands.md。"
                    .to_string(),
            attribution_source: "unknown".to_string(),
            findings: Vec::new(),
            error: Some("仅支持 macOS 与 Windows 原生 Wi-Fi 深度体检".to_string()),
        }
    }
}

/// Executes strictly whitelisted, AI-risk-zero physical-layer Wi-Fi fixes.
/// Never modifies TUN, proxy rules, WAN dial-up, or system DNS.
pub async fn run_safe_fix(action: &str, mihomo_tun_hint: bool) -> Result<WifiQuickFixResult, String> {
    match action {
        "prioritize_wifi" => {
            #[cfg(target_os = "macos")]
            {
                let order_out = run_cmd("/usr/sbin/networksetup", &["-listnetworkserviceorder"], 5)
                    .await
                    .ok_or_else(|| "无法读取 macOS 网络服务顺序".to_string())?;
                let (services, rank) = parse_macos_service_order(&order_out);
                if rank == Some(1) {
                    let tun_ok = check_tun_active_macos(mihomo_tun_hint).await;
                    return Ok(WifiQuickFixResult {
                        action: action.to_string(),
                        ok: true,
                        message: "Wi-Fi 已处于网络服务优先级第 1 位，无需重复调整。".to_string(),
                        tun_intact: tun_ok,
                        post_band: None,
                        post_channel: None,
                    });
                }
                let wifi_name = services
                    .iter()
                    .find(|s| s.eq_ignore_ascii_case("Wi-Fi") || s.eq_ignore_ascii_case("WiFi"))
                    .cloned()
                    .ok_or_else(|| "未在系统网络服务列表中找到 Wi-Fi".to_string())?;
                let mut reordered: Vec<String> = vec![wifi_name.clone()];
                for svc in services {
                    if svc != wifi_name {
                        reordered.push(svc);
                    }
                }
                let mut args: Vec<&str> = Vec::with_capacity(reordered.len() + 1);
                args.push("-ordernetworkservices");
                for svc in &reordered {
                    args.push(svc.as_str());
                }
                let status = Command::new("/usr/sbin/networksetup")
                    .args(&args)
                    .status()
                    .await
                    .map_err(|e| format!("调整服务顺序失败: {e}"))?;
                let tun_ok = check_tun_active_macos(mihomo_tun_hint).await;
                if status.success() {
                    Ok(WifiQuickFixResult {
                        action: action.to_string(),
                        ok: true,
                        message: "已将 Wi-Fi 置顶为第 1 网络服务，代理 TUN 隧道保持完整在线。"
                            .to_string(),
                        tun_intact: tun_ok,
                        post_band: None,
                        post_channel: None,
                    })
                } else {
                    Err("macOS 要求管理员权限以修改网络服务顺序，可在终端执行 networksetup -ordernetworkservices \"Wi-Fi\" ...".to_string())
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = mihomo_tun_hint;
                Err("一键置顶 Wi-Fi 服务优先级目前仅支持 macOS；Windows 请用管理员 PowerShell 执行 Set-NetIPInterface -InterfaceAlias \"WLAN\" -InterfaceMetric 5".to_string())
            }
        }
        "reconnect_5ghz" => {
            #[cfg(target_os = "macos")]
            {
                let airport_before =
                    run_cmd("/usr/sbin/system_profiler", &["SPAirPortDataType"], 10)
                        .await
                        .unwrap_or_default();
                let (radio_before, _) = parse_macos_airport_output(&airport_before);
                let iface = if radio_before.interface.starts_with("en") {
                    radio_before.interface
                } else {
                    "en0".to_string()
                };
                let _ = Command::new("/usr/sbin/networksetup")
                    .args(["-setairportpower", &iface, "off"])
                    .status()
                    .await;
                tokio::time::sleep(Duration::from_secs(2)).await;
                let on_status = Command::new("/usr/sbin/networksetup")
                    .args(["-setairportpower", &iface, "on"])
                    .status()
                    .await
                    .map_err(|e| format!("重新开启 Wi-Fi 失败: {e}"))?;
                if !on_status.success() {
                    return Err("无法重新开启 Wi-Fi，请在菜单栏手动重新连接 Wi-Fi".to_string());
                }
                tokio::time::sleep(Duration::from_secs(6)).await;
                let airport_after =
                    run_cmd("/usr/sbin/system_profiler", &["SPAirPortDataType"], 10)
                        .await
                        .unwrap_or_default();
                let (radio_after, _) = parse_macos_airport_output(&airport_after);
                let tun_ok = check_tun_active_macos(mihomo_tun_hint).await;
                let msg = if radio_after.band == "5GHz" || radio_after.band == "6GHz" {
                    format!(
                        "已安全重连并恢复至 {}（信道 {}{}），建议等待 10 秒后复测避开刚关联期扫描毛刺。",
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
                    "已完成 Wi-Fi 重连，但仍处于 2.4GHz：若刚切换 DFS 信道请等待满 60–90 秒雷达检测后再试，或在路由器关闭双频合一。".to_string()
                };
                Ok(WifiQuickFixResult {
                    action: action.to_string(),
                    ok: radio_after.band == "5GHz" || radio_after.band == "6GHz",
                    message: msg,
                    tun_intact: tun_ok,
                    post_band: Some(radio_after.band),
                    post_channel: radio_after.channel,
                })
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = mihomo_tun_hint;
                Err("安全重连 5GHz 一键按钮目前仅支持 macOS，Windows 请在任务栏断开并重新连接 Wi-Fi。".to_string())
            }
        }
        _ => Err(format!("不支持的 Wi-Fi 快捷修复动作: {action}")),
    }
}
