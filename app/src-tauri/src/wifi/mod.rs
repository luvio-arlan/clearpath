#[cfg(target_os = "macos")]
mod macos;
#[cfg(any(target_os = "macos", test))]
mod macos_parse;
mod parse;
#[cfg(any(windows, test))]
mod speedtest;
mod tune;
#[cfg(windows)]
mod windows;
#[cfg(any(windows, test))]
mod windows_parse;
#[cfg(windows)]
mod windows_wlan;
use crate::models::{LocalWifiReport, PingHopStats, WifiDiagProgress};
use reqwest::Client;
use std::net::IpAddr;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::net::TcpStream;
pub use tune::run_safe_fix;

static ROUTER_PROBE_CLIENT: OnceLock<Client> = OnceLock::new();

fn router_probe_client() -> Option<&'static Client> {
    if ROUTER_PROBE_CLIENT.get().is_none() {
        if let Ok(c) = crate::platform::http::client_builder()
            .no_proxy()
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

pub(crate) async fn serial_tcp_probe(
    key: &str,
    label: &str,
    target: &str,
    ports: &[u16],
    count: u32,
) -> Option<PingHopStats> {
    if count == 0 {
        return None;
    }
    let mut chosen_port: Option<u16> = None;
    let mut samples: Vec<f64> = Vec::with_capacity(count as usize);

    for &port in ports {
        let start = Instant::now();
        if matches!(
            tokio::time::timeout(
                Duration::from_millis(1200),
                TcpStream::connect((target, port))
            )
            .await,
            Ok(Ok(_))
        ) {
            chosen_port = Some(port);
            samples.push(start.elapsed().as_secs_f64() * 1000.0);
            break;
        }
    }
    let port = chosen_port?;
    for _ in 1..count {
        tokio::time::sleep(Duration::from_millis(80)).await;
        let start = Instant::now();
        if matches!(
            tokio::time::timeout(
                Duration::from_millis(1200),
                TcpStream::connect((target, port))
            )
            .await,
            Ok(Ok(_))
        ) {
            samples.push(start.elapsed().as_secs_f64() * 1000.0);
        }
    }
    if samples.is_empty() {
        return None;
    }
    let received = samples.len() as u32;
    let loss_pct = parse::round1(((count - received) as f64 / count as f64) * 100.0);
    let min = samples.iter().copied().fold(f64::INFINITY, f64::min);
    let max = samples.iter().copied().fold(0.0_f64, f64::max);
    let avg = samples.iter().sum::<f64>() / samples.len() as f64;
    let var = samples.iter().map(|v| (v - avg).powi(2)).sum::<f64>() / samples.len() as f64;
    Some(PingHopStats {
        key: key.to_string(),
        label: label.to_string(),
        target: format!("{target}:{port}"),
        sent: count,
        received,
        loss_pct,
        min_ms: Some(parse::round1(min)),
        avg_ms: Some(parse::round1(avg)),
        max_ms: Some(parse::round1(max)),
        jitter_ms: Some(parse::round1(var.sqrt())),
    })
}

pub(crate) async fn run_cmd(program: &str, args: &[&str], timeout_secs: u64) -> Option<String> {
    let mut cmd = crate::platform::process::silent_command(program);
    cmd.args(args).kill_on_drop(true);
    let fut = cmd.output();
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
    } else if lower.contains("miwifi")
        || lower.contains("xiaomi")
        || lower.contains("redmi")
        || lower.contains("小米")
    {
        Some("Xiaomi / Redmi (小米)".to_string())
    } else if lower.contains("tp-link")
        || lower.contains("tplink")
        || lower.contains("mercury")
        || lower.contains("falogin")
        || lower.contains("迅捷")
    {
        Some("TP-Link / 水星".to_string())
    } else if lower.contains("asus") || lower.contains("merlin") || lower.contains("华硕") {
        Some("ASUS / Merlin (华硕)".to_string())
    } else if lower.contains("openwrt") || lower.contains("immortalwrt") || lower.contains("luci") {
        Some("OpenWrt / LuCI".to_string())
    } else if lower.contains("huawei")
        || lower.contains("hilink")
        || lower.contains("honor")
        || lower.contains("华为")
    {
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
            if let Ok(bytes) = crate::local_probe::bounded_body(resp, 32 * 1024).await {
                let body = String::from_utf8_lossy(&bytes);
                let sample: String = body.chars().take(2400).collect();
                fp.push_str(&sample);
            }
        }
    }
    let brand = classify_router_brand(gw, &fp);
    (brand, Some(admin_url))
}

pub(crate) async fn check_tun_active(_mihomo_tun_hint: bool) -> bool {
    #[cfg(target_os = "macos")]
    {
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
    #[cfg(windows)]
    {
        crate::platform::uplink::network()
            .await
            .map(|net| net.tun_active)
            .unwrap_or(false)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        _mihomo_tun_hint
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
        macos::run_macos_diag(include_speed_test, vps_rtt_ms, mihomo_tun_hint, on_progress).await
    }
    #[cfg(target_os = "windows")]
    {
        windows::run_windows_diag(include_speed_test, vps_rtt_ms, mihomo_tun_hint, on_progress)
            .await
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (include_speed_test, vps_rtt_ms);
        emit_step(
            &on_progress,
            "quick",
            1,
            1,
            100,
            "平台暂不支持",
            "请参考文档手动排查",
        );
        LocalWifiReport {
            checked_at: crate::clock::now_rfc3339(),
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
            attribution:
                "当前平台暂未内置本地 Wi-Fi 采集器，请参考 references/wifi-router-guide.md。"
                    .to_string(),
            attribution_source: "unknown".to_string(),
            findings: Vec::new(),
            error: Some("请在搭载 Apple 芯片的 Mac 上运行 Wi-Fi 深度体检".to_string()),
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
