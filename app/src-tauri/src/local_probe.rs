use crate::models::{AiProbeResult, LeakCheckResult, NodeConfig};
use chrono::Utc;
use reqwest::Client;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::net::TcpStream;

const RTT_STRATEGY_TTL: Duration = Duration::from_secs(300);
/// A failed probe is re-tried once after this pause before it counts as a lost sample, so one
/// dropped SYN / Wi-Fi roam blip is not reported as packet loss.
const CONFIRM_RETRY_DELAY: Duration = Duration::from_millis(800);

/// How an RTT sample was measured. Methods are not comparable with each other (HEAD includes
/// server processing, the SSH banner is halved), so jitter/smoothing restart on a switch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RttMethod {
    /// TCP handshake bound to the physical uplink (bypasses TUN).
    UplinkTcp,
    /// Plain TCP handshake (may be answered by a local TUN stack when too fast).
    Tcp,
    /// Keep-alive HTTP HEAD to the panel (TUN-proof, includes server time).
    HttpHead,
    /// SSH banner arrival / 2 (last resort for hardened landing nodes).
    SshBanner,
}

impl RttMethod {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::UplinkTcp => "uplink-tcp",
            Self::Tcp => "tcp",
            Self::HttpHead => "http-head",
            Self::SshBanner => "ssh-banner",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RttSample {
    pub ms: f64,
    pub method: RttMethod,
}

static RTT_PREFER_HEAD: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
/// Tracks `(last_probe_instant, running_baseline_ms)` per panel URL so cold TLS handshakes
/// or brief server-side contention spikes never ratchet up the baseline threshold.
static LAST_HEAD_PROBE: OnceLock<Mutex<HashMap<String, (Instant, f64)>>> = OnceLock::new();
static RTT_HTTP_CLIENT: OnceLock<Client> = OnceLock::new();
static AI_PROBE_CLIENT: OnceLock<Client> = OnceLock::new();
static LEAK_V4_CLIENT: OnceLock<Client> = OnceLock::new();
static LEAK_V6_CLIENT: OnceLock<Client> = OnceLock::new();

pub async fn tcping(host: &str, port: u16) -> Option<f64> {
    let start = Instant::now();
    match tokio::time::timeout(Duration::from_secs(3), TcpStream::connect((host, port))).await {
        Ok(Ok(_stream)) => Some((start.elapsed().as_secs_f64() * 1000.0 * 10.0).round() / 10.0),
        _ => None,
    }
}

fn rtt_http_client() -> Option<&'static Client> {
    if RTT_HTTP_CLIENT.get().is_none() {
        if let Ok(c) = Client::builder()
            .danger_accept_invalid_certs(true)
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(3))
            .connect_timeout(Duration::from_secs(3))
            .pool_idle_timeout(Duration::from_secs(90))
            .build()
        {
            let _ = RTT_HTTP_CLIENT.set(c);
        }
    }
    RTT_HTTP_CLIENT.get()
}

fn ai_probe_client() -> Option<&'static Client> {
    if AI_PROBE_CLIENT.get().is_none() {
        if let Ok(c) = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(6))
            .local_address(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED))
            .pool_idle_timeout(Duration::from_secs(60))
            .user_agent(concat!("clearpath/", env!("CARGO_PKG_VERSION")))
            .build()
        {
            let _ = AI_PROBE_CLIENT.set(c);
        }
    }
    AI_PROBE_CLIENT.get()
}

pub(crate) fn leak_v4_client() -> Option<&'static Client> {
    if LEAK_V4_CLIENT.get().is_none() {
        if let Ok(c) = Client::builder()
            .timeout(Duration::from_secs(4))
            .local_address(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED))
            .pool_idle_timeout(Duration::from_secs(30))
            .build()
        {
            let _ = LEAK_V4_CLIENT.set(c);
        }
    }
    LEAK_V4_CLIENT.get()
}

fn leak_v6_client() -> Option<&'static Client> {
    if LEAK_V6_CLIENT.get().is_none() {
        if let Ok(c) = Client::builder()
            .timeout(Duration::from_millis(2500))
            .pool_idle_timeout(Duration::from_secs(30))
            .build()
        {
            let _ = LEAK_V6_CLIENT.set(c);
        }
    }
    LEAK_V6_CLIENT.get()
}

async fn probe_panel_head_rtt(trimmed_panel: &str) -> Option<f64> {
    if trimmed_panel.is_empty() {
        return None;
    }
    let client = rtt_http_client()?;
    let url = format!("{}/", trimmed_panel);

    let prev = LAST_HEAD_PROBE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .ok()
        .and_then(|m| m.get(trimmed_panel).copied());

    let start = Instant::now();
    if client.head(&url).send().await.is_err() {
        return None;
    }
    let first_ms = (start.elapsed().as_secs_f64() * 1000.0 * 10.0).round() / 10.0;

    // After idle intervals (>=8s), on initial cold connect, or when a single probe jumps
    // >=20% & >=25ms above the running baseline (e.g. server closed keep-alive or 3x-ui
    // panel contention), fire one immediate keep-alive follow-up HEAD and keep the faster RTT.
    let likely_cold = match prev {
        None => first_ms > 150.0,
        Some((last_at, baseline_ms)) => {
            last_at.elapsed() >= Duration::from_secs(8)
                || (first_ms > baseline_ms * 1.20 && (first_ms - baseline_ms) >= 25.0)
        }
    };

    let measured = if likely_cold {
        let t_warm = Instant::now();
        if client.head(&url).send().await.is_ok() {
            let warm_ms = (t_warm.elapsed().as_secs_f64() * 1000.0 * 10.0).round() / 10.0;
            first_ms.min(warm_ms)
        } else {
            first_ms
        }
    } else {
        first_ms
    };

    let next_baseline = match prev {
        None => measured,
        Some((_, prev_base)) => {
            // Pull baseline down faster than up so occasional congestion cannot ratchet it upward
            if measured < prev_base {
                prev_base * 0.55 + measured * 0.45
            } else {
                prev_base * 0.85 + measured * 0.15
            }
        }
    };

    if let Ok(mut m) = LAST_HEAD_PROBE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
    {
        m.insert(trimmed_panel.to_string(), (Instant::now(), next_baseline));
    }

    Some(measured)
}

/// Prefer a physical-uplink handshake before the TUN-aware fallback.
pub async fn probe_real_rtt(node: &NodeConfig) -> Option<RttSample> {
    #[cfg(any(target_os = "macos", windows))]
    if let Ok(ip) = node.host.parse::<std::net::IpAddr>() {
        if let Some(ms) = crate::platform::uplink::probe_candidates(&node.host, ip, &uplink_probe_ports(node)).await {
            return Some(RttSample { ms, method: RttMethod::UplinkTcp });
        }
    }
    probe_rtt_adaptive(&node.host, node.vless_port, node.ssh_port, &node.panel_url).await
}

/// `probe_real_rtt` with one confirming retry: only two consecutive failures count as loss.
pub async fn probe_real_rtt_confirmed(node: &NodeConfig) -> Option<RttSample> {
    if let Some(sample) = probe_real_rtt(node).await {
        return Some(sample);
    }
    tokio::time::sleep(CONFIRM_RETRY_DELAY).await;
    probe_real_rtt(node).await
}

/// Forget per-network probe state after the system resumes or the network changes: the uplink
/// interface, the remembered good port and the HEAD-vs-TCP strategy were learned on another link.
pub fn reset_network_state() {
    if let Some(Ok(mut m)) = RTT_PREFER_HEAD.get().map(Mutex::lock) {
        m.clear();
    }
    if let Some(Ok(mut m)) = LAST_HEAD_PROBE.get().map(Mutex::lock) {
        m.clear();
    }
    #[cfg(any(target_os = "macos", windows))]
    crate::platform::uplink::reset_cache();
}

/// Candidate ports for the uplink-bound handshake: panel HTTP, subscription HTTP, Reality,
/// then SSH as last-resort fallback for hardened Route B landing nodes whose public HTTP/443
/// ports are closed in UFW (steady-state polling caches the first reachable port in `uplink.rs`).
fn uplink_probe_ports(node: &NodeConfig) -> Vec<u16> {
    let http_ports = [Some(node.panel_url.as_str()), node.sub_url.as_deref()]
        .into_iter()
        .flatten()
        .filter_map(|url| reqwest::Url::parse(url.trim()).ok())
        .filter(|url| url.host_str() == Some(node.host.as_str()))
        .filter_map(|url| url.port_or_known_default());
    let mut ports: Vec<u16> = Vec::with_capacity(4);
    for port in http_ports
        .chain(std::iter::once(node.vless_port))
        .chain((node.ssh_port > 0).then_some(node.ssh_port))
    {
        if port > 0 && !ports.contains(&port) {
            ports.push(port);
        }
    }
    ports
}

/// TUN-aware fallback: adaptively bypasses Clash TUN's local SYN-ACK hijack via panel `HEAD`
/// keep-alive probes (or SSH banner timing) when a plain TCP handshake is suspiciously fast.
async fn probe_rtt_adaptive(
    host: &str,
    vless_port: u16,
    ssh_port: u16,
    panel_url: &str,
) -> Option<RttSample> {
    let trimmed_panel = panel_url.trim().trim_end_matches('/');
    let key = format!("{}:{}", host, vless_port);
    let prefer_head = RTT_PREFER_HEAD
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .ok()
        .and_then(|m| m.get(&key).copied())
        .is_some_and(|t| t.elapsed() < RTT_STRATEGY_TTL);

    let head = |ms| RttSample { ms, method: RttMethod::HttpHead };
    if prefer_head {
        if let Some(ms) = probe_panel_head_rtt(trimmed_panel).await {
            return Some(head(ms));
        }
    }

    let tcp_rtt = tcping(host, vless_port).await;
    if let Some(ms) = tcp_rtt {
        if ms >= 15.0 {
            if let Ok(mut m) = RTT_PREFER_HEAD
                .get_or_init(|| Mutex::new(HashMap::new()))
                .lock()
            {
                m.remove(&key);
            }
            return Some(RttSample { ms, method: RttMethod::Tcp });
        }
        if !trimmed_panel.is_empty() {
            if let Ok(mut m) = RTT_PREFER_HEAD
                .get_or_init(|| Mutex::new(HashMap::new()))
                .lock()
            {
                m.insert(key, Instant::now());
            }
        }
    }

    if let Some(ms) = probe_panel_head_rtt(trimmed_panel).await {
        return Some(head(ms));
    }

    if ssh_port > 0 {
        use tokio::io::AsyncReadExt;
        let start = Instant::now();
        if let Ok(Ok(mut stream)) =
            tokio::time::timeout(Duration::from_secs(3), TcpStream::connect((host, ssh_port))).await
        {
            let mut buf = [0u8; 32];
            if let Ok(Ok(n)) =
                tokio::time::timeout(Duration::from_secs(3), stream.read(&mut buf)).await
            {
                if n > 0 {
                    let one_rtt =
                        ((start.elapsed().as_secs_f64() * 1000.0 / 2.0) * 10.0).round() / 10.0;
                    return Some(RttSample { ms: one_rtt, method: RttMethod::SshBanner });
                }
            }
        }
    }

    tcp_rtt.map(|ms| RttSample { ms, method: RttMethod::Tcp })
}

pub(crate) async fn fetch_exit_ipv4(client: &Client) -> Option<String> {
    const PROVIDERS: [&str; 3] = [
        "https://api.ipify.org",
        "https://ipinfo.io/ip",
        "https://ifconfig.me/ip",
    ];
    for url in PROVIDERS {
        if let Ok(resp) = client.get(url).send().await {
            if resp.status().is_success() {
                if let Ok(text) = resp.text().await {
                    let trimmed = text.trim();
                    if !trimmed.is_empty() && trimmed.parse::<std::net::Ipv4Addr>().is_ok() {
                        return Some(trimmed.to_string());
                    }
                }
            }
        }
    }
    None
}

pub async fn run_leak_check(vps_host: Option<&str>) -> LeakCheckResult {
    let client_v4 = leak_v4_client();
    let client_v6 = leak_v6_client();

    let (exit_ipv4, ipv6_leak) = tokio::join!(
        async {
            match client_v4 {
                Some(c) => fetch_exit_ipv4(c).await,
                None => None,
            }
        },
        async {
            if let Some(c) = client_v6 {
                match c.get("https://api6.ipify.org").send().await {
                    Ok(resp) if resp.status().is_success() => resp
                        .text()
                        .await
                        .ok()
                        .is_some_and(|s| s.contains(':')),
                    _ => false,
                }
            } else {
                false
            }
        }
    );

    let matches_vps_ip = match (exit_ipv4.as_deref(), vps_host) {
        (Some(exit), Some(host)) => exit == host,
        _ => false,
    };

    LeakCheckResult {
        exit_ipv4,
        ipv6_leak,
        matches_vps_ip,
        checked_at: Utc::now().to_rfc3339(),
    }
}

pub async fn probe_ai_endpoints() -> Vec<AiProbeResult> {
    let targets = [
        ("Anthropic API", "api.anthropic.com", "https://api.anthropic.com/"),
        ("OpenAI API", "api.openai.com", "https://api.openai.com/v1/models"),
        (
            "Gemini API",
            "generativelanguage.googleapis.com",
            "https://generativelanguage.googleapis.com/",
        ),
        ("GitHub API", "api.github.com", "https://api.github.com/zen"),
        ("Google 204", "www.google.com", "https://www.google.com/generate_204"),
    ];

    let Some(client) = ai_probe_client() else {
        return Vec::new();
    };

    let mut handles = Vec::with_capacity(targets.len());
    for (name, host, url) in targets {
        let c = client;
        handles.push(tokio::spawn(async move {
            // 1) Warmup HEAD opens TCP + proxy tunnel + TLS 1.3 + HTTP/2 connection
            //    so cold handshake overhead does not inflate interactive 1-RTT latency.
            let t_cold = Instant::now();
            match c.head(url).send().await {
                Ok(resp) => {
                    let code = resp.status().as_u16();
                    let cold_ms = (t_cold.elapsed().as_secs_f64() * 1000.0).round().max(1.0);
                    drop(resp);

                    // 2) Two back-to-back warmed HEAD probes over the live keep-alive/H2 stream;
                    //    take the best (min) to suppress single-packet proxy micro-stutters.
                    let mut best_warm_ms: Option<f64> = None;
                    for _ in 0..2 {
                        let t = Instant::now();
                        if let Ok(r) = c.head(url).send().await {
                            let ms = (t.elapsed().as_secs_f64() * 1000.0).round().max(1.0);
                            drop(r);
                            best_warm_ms = Some(match best_warm_ms {
                                Some(prev) => prev.min(ms),
                                None => ms,
                            });
                        }
                    }

                    let ok = code < 500 && code != 451;
                    AiProbeResult {
                        name: name.to_string(),
                        host: host.to_string(),
                        ok,
                        status_code: Some(code),
                        latency_ms: Some(best_warm_ms.unwrap_or(cold_ms)),
                        cold_latency_ms: Some(cold_ms),
                        error: if ok { None } else { Some(format!("HTTP {}", code)) },
                    }
                }
                Err(e) => AiProbeResult {
                    name: name.to_string(),
                    host: host.to_string(),
                    ok: false,
                    status_code: None,
                    latency_ms: None,
                    cold_latency_ms: None,
                    error: Some(e.to_string()),
                },
            }
        }));
    }

    let mut results = Vec::with_capacity(handles.len());
    for h in handles {
        if let Ok(r) = h.await {
            results.push(r);
        }
    }
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uplink_ports_prefer_http_listeners_and_dedupe_reality_port() {
        let node = NodeConfig {
            id: "n1".into(),
            name: "n".into(),
            flag: "🌐".into(),
            city: "LA".into(),
            isp_tag: "Dual ISP".into(),
            host: "1.2.3.4".into(),
            vless_port: 443,
            panel_url: "http://1.2.3.4:2053/base".into(),
            panel_username: None,
            sub_url: Some("http://1.2.3.4:2096/sub/abc".into()),
            mihomo_sub_url: None,
            ssh_port: 22,
            ssh_user: "root".into(),
            ssh_key_path: None,
            reality_target: None,
            monthly_total_gb: 1000.0,
            reset_day: 1,
            created_at: String::new(),
            source: "test".into(),
        };
        assert_eq!(uplink_probe_ports(&node), vec![2053, 2096, 443, 22]);

        let cdn_panel = NodeConfig {
            panel_url: "https://panel.example.com/base".into(),
            sub_url: Some("http://1.2.3.4:443/sub/abc".into()),
            ssh_port: 2222,
            ..node.clone()
        };
        assert_eq!(uplink_probe_ports(&cdn_panel), vec![443, 2222]);

        let no_ssh = NodeConfig {
            panel_url: "https://panel.example.com/base".into(),
            sub_url: None,
            ssh_port: 0,
            ..node
        };
        assert_eq!(uplink_probe_ports(&no_ssh), vec![443]);
    }
}
