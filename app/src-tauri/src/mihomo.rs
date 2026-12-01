use crate::models::LocalShieldStatus;
use crate::platform::clash_verge_config_dir;
use http_body_util::BodyExt;
use reqwest::Client;
use serde::de::DeserializeOwned;
use serde::Deserialize;
#[cfg(unix)]
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::sync::watch;

const SLOW_SHIELD_TTL: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Debug)]
pub struct LiveTrafficSample {
    pub updated_at: Instant,
    pub up_bps: u64,
    pub down_bps: u64,
    pub up_total: u64,
    pub down_total: u64,
}

#[derive(Clone)]
struct CachedSlowShield {
    fetched_at: Instant,
    mihomo_source: String,
    mode: String,
    ipv6_disabled: Option<bool>,
    tcp_concurrent: Option<bool>,
    tun_enabled: Option<bool>,
    tun_stack: Option<String>,
    fake_ip_enabled: Option<bool>,
    quic_blocked: Option<bool>,
}

#[derive(Clone)]
struct CachedDnsCheck {
    mtime: Option<SystemTime>,
    fake_ip_enabled: bool,
}

#[derive(Deserialize)]
struct MihomoTrafficFrame {
    #[serde(default)]
    up: u64,
    #[serde(default)]
    down: u64,
    #[serde(default, rename = "upTotal")]
    up_total: u64,
    #[serde(default, rename = "downTotal")]
    down_total: u64,
}

#[derive(Deserialize)]
struct MihomoTunCfg {
    enable: Option<bool>,
    stack: Option<String>,
}

#[derive(Deserialize)]
struct MihomoConfigsResp {
    mode: Option<String>,
    ipv6: Option<bool>,
    #[serde(rename = "tcp-concurrent")]
    tcp_concurrent: Option<bool>,
    tun: Option<MihomoTunCfg>,
}

#[derive(Deserialize)]
struct MihomoConnEntry {
    #[serde(default)]
    chains: Vec<String>,
}

#[derive(Deserialize)]
struct MihomoConnectionsResp {
    #[serde(default, rename = "uploadTotal")]
    upload_total: u64,
    #[serde(default, rename = "downloadTotal")]
    download_total: u64,
    #[serde(default)]
    connections: Vec<MihomoConnEntry>,
}

#[derive(Deserialize)]
struct MihomoRuleEntry {
    #[serde(default)]
    payload: String,
    #[serde(default)]
    proxy: String,
}

#[derive(Deserialize)]
struct MihomoRulesResp {
    #[serde(default)]
    rules: Vec<MihomoRuleEntry>,
}

static PREV_TRAFFIC: Mutex<Option<(Instant, u64, u64)>> = Mutex::new(None);
static LIVE_TRAFFIC_TX: OnceLock<watch::Sender<Option<LiveTrafficSample>>> = OnceLock::new();
static TRAFFIC_STREAM_STARTED: OnceLock<()> = OnceLock::new();
static SLOW_SHIELD_CACHE: OnceLock<Mutex<Option<CachedSlowShield>>> = OnceLock::new();
static DNS_FILE_CACHE: OnceLock<Mutex<Option<CachedDnsCheck>>> = OnceLock::new();
static MIHOMO_HTTP_CLIENT: OnceLock<Client> = OnceLock::new();
#[cfg(unix)]
static CURRENT_UID: OnceLock<String> = OnceLock::new();

fn live_traffic_tx() -> &'static watch::Sender<Option<LiveTrafficSample>> {
    LIVE_TRAFFIC_TX.get_or_init(|| {
        let (tx, _rx) = watch::channel(None);
        tx
    })
}

pub fn subscribe_live_traffic() -> watch::Receiver<Option<LiveTrafficSample>> {
    ensure_traffic_stream();
    live_traffic_tx().subscribe()
}

pub fn latest_live_traffic() -> Option<LiveTrafficSample> {
    (*live_traffic_tx().borrow()).filter(|s| s.updated_at.elapsed() <= Duration::from_secs(4))
}

fn update_live_traffic_line(line: &str) {
    let trimmed = line.trim();
    let Some(start) = trimmed.find('{') else {
        return;
    };
    let Some(end) = trimmed.rfind('}') else {
        return;
    };
    if end <= start {
        return;
    }
    if let Ok(frame) = serde_json::from_str::<MihomoTrafficFrame>(&trimmed[start..=end]) {
        let sample = LiveTrafficSample {
            updated_at: Instant::now(),
            up_bps: frame.up,
            down_bps: frame.down,
            up_total: frame.up_total,
            down_total: frame.down_total,
        };
        live_traffic_tx().send_replace(Some(sample));
    }
}

async fn ipc_response(
    stream: impl AsyncRead + AsyncWrite + Unpin + Send + 'static,
    endpoint: &str,
    host: &str,
    secret: Option<&str>,
) -> Result<hyper::body::Incoming, String> {
    let (mut sender, conn) =
        hyper::client::conn::http1::handshake(hyper_util::rt::TokioIo::new(stream))
            .await
            .map_err(|e| e.to_string())?;
    tokio::spawn(async move {
        let _ = conn.await;
    });
    let mut request = hyper::Request::get(endpoint).header("Host", host);
    if let Some(secret) = secret {
        request = request.header("Authorization", format!("Bearer {secret}"));
    }
    let request = request
        .body(http_body_util::Empty::<bytes::Bytes>::new())
        .map_err(|e| e.to_string())?;
    let response = tokio::time::timeout(Duration::from_secs(3), sender.send_request(request))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("controller HTTP {}", response.status()));
    }
    Ok(response.into_body())
}

async fn stream_traffic(
    mut body: hyper::body::Incoming,
    connected: &mut bool,
) -> Result<(), String> {
    let mut pending = Vec::new();
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(5), body.frame())
            .await
            .map_err(|e| e.to_string())?
            .ok_or("traffic EOF")?
            .map_err(|e| e.to_string())?;
        if let Ok(bytes) = frame.into_data() {
            for piece in bytes.split_inclusive(|b| *b == b'\n') {
                if pending.len() + piece.len() > 65536 {
                    return Err("traffic frame too large".into());
                }
                pending.extend_from_slice(piece);
                if pending.ends_with(b"\n") {
                    if let Ok(line) = std::str::from_utf8(&pending) {
                        update_live_traffic_line(line);
                        *connected = true;
                    }
                    pending.clear();
                }
            }
        }
    }
}

#[cfg(unix)]
async fn stream_unix_traffic(path: &PathBuf, connected: &mut bool) -> Result<(), String> {
    let stream = tokio::time::timeout(
        Duration::from_secs(2),
        tokio::net::UnixStream::connect(path),
    )
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    stream_traffic(
        ipc_response(stream, "/traffic", "localhost", None).await?,
        connected,
    )
    .await
}

#[cfg(windows)]
const PIPE_PATH: &str = r"\\.\pipe\verge-mihomo";

#[cfg(windows)]
async fn open_mihomo_pipe() -> Option<tokio::net::windows::named_pipe::NamedPipeClient> {
    const ERROR_PIPE_BUSY: i32 = 231;
    for attempt in 0..6u32 {
        match tokio::net::windows::named_pipe::ClientOptions::new().open(PIPE_PATH) {
            Ok(client) => return Some(client),
            Err(err) if err.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                tokio::time::sleep(Duration::from_millis(25 * u64::from(attempt + 1))).await;
            }
            Err(_) => return None,
        }
    }
    None
}

#[cfg(windows)]
async fn stream_pipe_traffic(connected: &mut bool) {
    let (_, secret) = controller().await;
    if let Some(stream) = open_mihomo_pipe().await {
        if let Ok(body) = ipc_response(stream, "/traffic", "localhost", secret.as_deref()).await {
            let _ = stream_traffic(body, connected).await;
        }
    }
}

pub fn parse_clash_controller_yaml(content: &str) -> (Option<String>, Option<String>) {
    #[derive(Default, Deserialize)]
    struct Config {
        #[serde(rename = "external-controller")]
        controller: Option<String>,
        secret: Option<String>,
    }
    let cfg = serde_yaml::from_str::<Config>(content).unwrap_or_default();
    (
        cfg.controller.and_then(|s| {
            let url = reqwest::Url::parse(&format!("http://{s}")).ok()?;
            if url.path() != "/"
                || url.query().is_some()
                || url.fragment().is_some()
                || !url.username().is_empty()
                || url.password().is_some()
            {
                return None;
            }
            let host = match url.host_str()? {
                "0.0.0.0" => "127.0.0.1",
                "[::]" => "[::1]",
                other => other,
            };
            Some(format!("{host}:{}", url.port_or_known_default()?))
        }),
        cfg.secret.filter(|s| !s.is_empty()),
    )
}
async fn controller() -> (String, Option<String>) {
    static CACHE: tokio::sync::Mutex<Option<(Instant, String, Option<String>)>> =
        tokio::sync::Mutex::const_new(None);
    let mut cache = CACHE.lock().await;
    if let Some((_, host, secret)) = cache
        .as_ref()
        .filter(|(at, _, _)| at.elapsed() < Duration::from_secs(5))
    {
        return (host.clone(), secret.clone());
    }
    let (mut address, mut secret) = (None, None);
    if let Some(dir) = clash_verge_config_dir().await {
        for file in ["clash-verge.yaml", "verge.yaml", "config.yaml"] {
            if let Ok(text) = tokio::fs::read_to_string(dir.join(file)).await {
                let (host, token) = parse_clash_controller_yaml(&text);
                if host.is_some() || token.is_some() {
                    address = host;
                    secret = token;
                    break;
                }
            }
        }
    }
    let address = address.unwrap_or_else(|| "127.0.0.1:9097".into());
    *cache = Some((Instant::now(), address.clone(), secret.clone()));
    (address, secret)
}
async fn stream_http_traffic(connected: &mut bool) -> Result<(), String> {
    let (host, secret) = controller().await;
    let stream = tokio::time::timeout(Duration::from_secs(2), TcpStream::connect(&host))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    stream_traffic(
        ipc_response(stream, "/traffic", &host, secret.as_deref()).await?,
        connected,
    )
    .await
}

const RECONNECT_MIN: Duration = Duration::from_secs(2);
const RECONNECT_MAX: Duration = Duration::from_secs(30);

pub fn ensure_traffic_stream() {
    TRAFFIC_STREAM_STARTED.get_or_init(|| {
        let _ = live_traffic_tx();
        tokio::spawn(async move {
            let mut backoff = RECONNECT_MIN;
            loop {
                let mut connected = false;
                #[cfg(unix)]
                let via_socket = match find_mihomo_socket().await {
                    Some(sock) => {
                        let _ = stream_unix_traffic(&sock, &mut connected).await;
                        connected
                    }
                    None => false,
                };
                #[cfg(windows)]
                let via_socket = {
                    stream_pipe_traffic(&mut connected).await;
                    connected
                };
                if !via_socket {
                    let _ = stream_http_traffic(&mut connected).await;
                }
                // Exponential backoff (2s → 4s → 8s → 16s → 30s), reset once a stream was established.
                if connected {
                    backoff = RECONNECT_MIN;
                }
                tokio::time::sleep(backoff).await;
                backoff = (backoff * 2).min(RECONNECT_MAX);
            }
        });
    });
}

fn mihomo_http_client() -> Result<&'static Client, String> {
    if let Some(c) = MIHOMO_HTTP_CLIENT.get() {
        return Ok(c);
    }
    let client = Client::builder()
        .timeout(Duration::from_secs(2))
        .no_proxy()
        .build()
        .map_err(|e| e.to_string())?;
    let _ = MIHOMO_HTTP_CLIENT.set(client);
    MIHOMO_HTTP_CLIENT
        .get()
        .ok_or_else(|| "mihomo http client unavailable".to_string())
}

/// Current user id without spawning `id -u` (which would block a Tokio worker).
#[cfg(target_os = "macos")]
async fn current_uid() -> Option<u32> {
    // SAFETY: `getuid` takes no arguments, never fails and has no side effects.
    Some(unsafe { libc::getuid() })
}

#[cfg(all(unix, not(target_os = "macos")))]
async fn current_uid() -> Option<u32> {
    use std::os::unix::fs::MetadataExt;
    let home = dirs::home_dir()?;
    tokio::fs::metadata(home).await.ok().map(|m| m.uid())
}

#[cfg(unix)]
async fn find_mihomo_socket() -> Option<PathBuf> {
    let uid = match CURRENT_UID.get() {
        Some(uid) => uid,
        None => {
            let uid = current_uid().await.unwrap_or(501).to_string();
            CURRENT_UID.get_or_init(|| uid)
        }
    };

    let candidates = [
        PathBuf::from(format!(
            "/var/run/clash-verge-service/users/{}/verge-mihomo.sock",
            uid
        )),
        PathBuf::from("/tmp/verge/verge-mihomo.sock"),
    ];
    for p in candidates {
        if tokio::fs::try_exists(&p).await.unwrap_or(false) {
            return Some(p);
        }
    }
    None
}

#[cfg(unix)]
async fn unix_http_get_typed<T: DeserializeOwned>(
    sock_path: &PathBuf,
    endpoint: &str,
) -> Result<T, String> {
    let stream = tokio::time::timeout(
        Duration::from_secs(2),
        tokio::net::UnixStream::connect(sock_path),
    )
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    ipc_get_typed(stream, endpoint, None).await
}

async fn ipc_get_typed<T: DeserializeOwned>(
    stream: impl AsyncRead + AsyncWrite + Unpin + Send + 'static,
    endpoint: &str,
    secret: Option<&str>,
) -> Result<T, String> {
    let body = ipc_response(stream, endpoint, "localhost", secret).await?;
    let data = tokio::time::timeout(
        Duration::from_secs(2),
        http_body_util::Limited::new(body, 32 * 1024 * 1024).collect(),
    )
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?
    .to_bytes();
    serde_json::from_slice(&data).map_err(|e| e.to_string())
}
#[cfg(windows)]
async fn pipe_http_get_typed<T: DeserializeOwned>(endpoint: &str) -> Option<(T, String)> {
    let (_, secret) = controller().await;
    let stream = open_mihomo_pipe().await?;
    let value = ipc_get_typed(stream, endpoint, secret.as_deref()).await.ok()?;
    Some((value, "named-pipe".into()))
}

async fn http_mihomo_get_typed<T: DeserializeOwned>(endpoint: &str) -> Result<T, String> {
    let client = mihomo_http_client()?;
    let (host, secret) = controller().await;
    let mut request = client.get(format!("http://{host}{endpoint}"));
    if let Some(secret) = secret {
        request = request.bearer_auth(secret);
    }
    let resp = request.send().await.map_err(|e| e.to_string())?;
    resp.json::<T>().await.map_err(|e| e.to_string())
}

async fn mihomo_get_typed<T: DeserializeOwned>(endpoint: &str) -> Result<(T, String), String> {
    #[cfg(unix)]
    {
        if let Some(sock) = find_mihomo_socket().await {
            if let Ok(val) = unix_http_get_typed(&sock, endpoint).await {
                return Ok((val, "unix-socket".to_string()));
            }
        }
    }
    #[cfg(windows)]
    if let Some(value) = pipe_http_get_typed(endpoint).await {
        return Ok(value);
    }
    let val = http_mihomo_get_typed(endpoint).await?;
    Ok((val, "http-api".to_string()))
}

async fn check_fake_ip_config_async() -> Option<bool> {
    let dns_path = clash_verge_config_dir().await?.join("dns_config.yaml");
    let mtime = tokio::fs::metadata(&dns_path).await.ok()?.modified().ok();

    {
        let cache = DNS_FILE_CACHE.get_or_init(|| Mutex::new(None));
        if let Ok(guard) = cache.lock() {
            if let Some(entry) = guard.as_ref() {
                if entry.mtime == mtime && mtime.is_some() {
                    return Some(entry.fake_ip_enabled);
                }
            }
        }
    }

    let content = tokio::fs::read_to_string(&dns_path).await.ok()?;
    let enabled = content.contains("fake-ip");
    if let Ok(mut guard) = DNS_FILE_CACHE.get_or_init(|| Mutex::new(None)).lock() {
        *guard = Some(CachedDnsCheck {
            mtime,
            fake_ip_enabled: enabled,
        });
    }
    Some(enabled)
}

async fn refresh_slow_shield_cache() -> Option<CachedSlowShield> {
    let (cfg_res, rules_res, fake_ip_enabled) = tokio::join!(
        mihomo_get_typed::<MihomoConfigsResp>("/configs"),
        mihomo_get_typed::<MihomoRulesResp>("/rules"),
        check_fake_ip_config_async()
    );

    let (cfg, src) = cfg_res.ok()?;
    let quic_blocked = rules_res.ok().map(|(rules, _)| {
        rules.rules.iter().any(|r| {
            r.proxy.eq_ignore_ascii_case("REJECT")
                && r.payload.to_ascii_uppercase().contains("UDP")
                && r.payload.contains("443")
        })
    });

    let entry = CachedSlowShield {
        fetched_at: Instant::now(),
        mihomo_source: src,
        mode: cfg.mode.unwrap_or_else(|| "rule".to_string()),
        ipv6_disabled: cfg.ipv6.map(|b| !b),
        tcp_concurrent: cfg.tcp_concurrent,
        tun_enabled: cfg.tun.as_ref().and_then(|t| t.enable),
        tun_stack: cfg.tun.and_then(|t| t.stack),
        fake_ip_enabled,
        quic_blocked,
    };

    if let Ok(mut guard) = SLOW_SHIELD_CACHE.get_or_init(|| Mutex::new(None)).lock() {
        *guard = Some(entry.clone());
    }
    Some(entry)
}

/// `with_connections = false` (no window visible) skips the potentially large `/connections`
/// payload; the tray speed comes from the `/traffic` stream and the counters are not shown.
pub async fn probe_local_shield(force_slow: bool, with_connections: bool) -> LocalShieldStatus {
    let mut shield = LocalShieldStatus {
        mihomo_source: "offline".to_string(),
        mode: "unknown".to_string(),
        ..Default::default()
    };

    let cached_slow = if !force_slow {
        SLOW_SHIELD_CACHE
            .get_or_init(|| Mutex::new(None))
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .filter(|c| c.fetched_at.elapsed() < SLOW_SHIELD_TTL)
    } else {
        None
    };

    let conns_fut = async {
        if with_connections {
            Some(mihomo_get_typed::<MihomoConnectionsResp>("/connections").await)
        } else {
            None
        }
    };
    let (slow_opt, conns_res) = if let Some(cached) = cached_slow {
        match conns_fut.await {
            Some(Err(e)) => {
                if let Ok(mut g) = SLOW_SHIELD_CACHE.get_or_init(|| Mutex::new(None)).lock() {
                    *g = None;
                }
                (None, Some(Err(e)))
            }
            conns => (Some(cached), conns),
        }
    } else {
        tokio::join!(refresh_slow_shield_cache(), conns_fut)
    };

    if let Some(slow) = slow_opt {
        shield.mihomo_connected = true;
        shield.mihomo_source = slow.mihomo_source;
        shield.mode = slow.mode;
        shield.ipv6_disabled = slow.ipv6_disabled;
        shield.tcp_concurrent = slow.tcp_concurrent;
        shield.tun_enabled = slow.tun_enabled;
        shield.tun_stack = slow.tun_stack;
        shield.fake_ip_enabled = slow.fake_ip_enabled;
        shield.quic_blocked = slow.quic_blocked;
    }

    if shield.mihomo_connected {
        ensure_traffic_stream();
        let live_sample = latest_live_traffic();

        if let Some(s) = live_sample {
            shield.local_up_bps = s.up_bps;
            shield.local_down_bps = s.down_bps;
            shield.local_up_total = s.up_total;
            shield.local_down_total = s.down_total;
        }

        if let Some(Ok((conns, _))) = conns_res {
            if shield.local_up_total == 0 {
                shield.local_up_total = conns.upload_total;
            }
            if shield.local_down_total == 0 {
                shield.local_down_total = conns.download_total;
            }

            if live_sample.is_none() {
                let now = Instant::now();
                if let Ok(mut guard) = PREV_TRAFFIC.lock() {
                    if let Some((prev_t, prev_up, prev_down)) = *guard {
                        let dt = now.duration_since(prev_t).as_secs_f64();
                        if dt >= 0.25 {
                            shield.local_up_bps =
                                (conns.upload_total.saturating_sub(prev_up) as f64 / dt) as u64;
                            shield.local_down_bps =
                                (conns.download_total.saturating_sub(prev_down) as f64 / dt) as u64;
                        }
                    }
                    *guard = Some((now, conns.upload_total, conns.download_total));
                }
            }

            shield.active_connections = conns.connections.len();
            let mut direct = 0usize;
            let mut proxy = 0usize;
            for c in &conns.connections {
                let is_direct = c
                    .chains
                    .first()
                    .is_some_and(|s| s.eq_ignore_ascii_case("DIRECT"));
                if is_direct {
                    direct += 1;
                } else {
                    proxy += 1;
                }
            }
            shield.direct_connections = direct;
            shield.proxy_connections = proxy;
        }
    }

    shield
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn authenticated_stream_decodes_http_chunks_before_json_lines() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let (client, server) = tokio::io::duplex(2048);
        let peer = tokio::spawn(async move {
            let mut reader = BufReader::new(server);
            let mut headers = String::new();
            while !headers.ends_with("\r\n\r\n") {
                assert_ne!(reader.read_line(&mut headers).await.unwrap(), 0);
            }
            assert!(headers.starts_with("GET /traffic HTTP/1.1\r\n"));
            assert!(headers
                .to_ascii_lowercase()
                .contains("authorization: bearer test\r\n"));
            let writer = reader.get_mut();
            writer
                .write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n")
                .await
                .unwrap();
            for part in ["{\"up\":12,", "\"down\":34}\n"] {
                writer
                    .write_all(format!("{:x}\r\n{part}\r\n", part.len()).as_bytes())
                    .await
                    .unwrap();
            }
            writer.write_all(b"0\r\n\r\n").await.unwrap();
        });
        let body = ipc_response(client, "/traffic", "localhost", Some("test"))
            .await
            .unwrap();
        let mut connected = false;
        assert_eq!(
            stream_traffic(body, &mut connected).await.unwrap_err(),
            "traffic EOF"
        );
        peer.await.unwrap();
        assert!(connected);
        let sample = latest_live_traffic().unwrap();
        assert_eq!((sample.up_bps, sample.down_bps), (12, 34));
    }

    #[test]
    fn controller_yaml() {
        let (host, secret) = parse_clash_controller_yaml(
            "external-controller: '0.0.0.0:7890' # comment\nsecret: 'a#b:c'",
        );
        assert_eq!(host.as_deref(), Some("127.0.0.1:7890"));
        assert_eq!(secret.as_deref(), Some("a#b:c"));
        assert_eq!(
            parse_clash_controller_yaml("nested: {secret: nope}"),
            (None, None)
        );
    }
}
