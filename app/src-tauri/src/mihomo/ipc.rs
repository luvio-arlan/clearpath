//! Mihomo controller transport + discovery across GUI clients: Clash Verge Rev, Clash Party
//! (ex Mihomo Party), Sparkle and bare cores / ClashX Meta / FlClash on TCP. Unix sockets, named
//! pipes and TCP all speak HTTP/1.1 through hyper, so there is a single request path.
use crate::platform::clash_verge_config_dir;
use http_body_util::BodyExt;
use serde::de::DeserializeOwned;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;

/// Socket / pipe name prefixes of known mihomo GUI clients (matched case-insensitively).
const IPC_NAME_PREFIXES: [&str; 4] = ["verge-mihomo", "mihomo-party", "sparkle-mihomo", "mihomo"];
/// Verge's default controller, then the mihomo / ClashX Meta / FlClash default.
const DEFAULT_TCP_CONTROLLERS: [&str; 2] = ["127.0.0.1:9097", "127.0.0.1:9090"];
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
const DEFAULT_REQ_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Endpoint {
    /// Clearpath's own helper-supervised core (loopback + per-boot secret); always tried first.
    Managed(String),
    #[cfg(unix)]
    Unix(std::path::PathBuf),
    #[cfg(windows)]
    Pipe(String),
    Tcp(String),
}

impl Endpoint {
    fn token<'a>(&self, configured: Option<&str>, secret: Option<&'a str>) -> Option<&'a str> {
        secret.filter(|_| matches!(self, Self::Tcp(host) if Some(host.as_str()) == configured))
    }
    fn source(&self) -> &'static str {
        match self {
            Self::Managed(_) => "managed-core",
            #[cfg(unix)]
            Self::Unix(_) => "unix-socket",
            #[cfg(windows)]
            Self::Pipe(_) => "named-pipe",
            Self::Tcp(_) => "http-api",
        }
    }
}

/// Last controller that answered; kept until it fails so the choice is stable when several
/// clients are installed, and discovery (directory scans) only runs after a failure.
static LAST_GOOD: Mutex<Option<Endpoint>> = Mutex::new(None);
/// `(host:port, secret)` of the managed core while the engine reports it alive.
static MANAGED: Mutex<Option<(String, String)>> = Mutex::new(None);

pub fn set_managed_controller(controller: Option<(String, String)>) -> bool {
    if let Ok(mut g) = MANAGED.lock() {
        if *g != controller {
            *g = controller;
            remember(None);
            return true;
        }
    }
    false
}

pub fn is_managed_active() -> bool {
    MANAGED.lock().ok().is_some_and(|g| g.is_some())
}

fn managed() -> Option<(Endpoint, String)> {
    MANAGED.lock().ok()?.clone().map(|(host, secret)| (Endpoint::Managed(host), secret))
}

fn remember(ep: Option<Endpoint>) {
    if let Ok(mut g) = LAST_GOOD.lock() {
        *g = ep;
    }
}

fn is_mihomo_ipc_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    IPC_NAME_PREFIXES.iter().any(|p| lower.starts_with(p))
}

#[cfg(test)]
pub(super) async fn ipc_response(
    stream: impl AsyncRead + AsyncWrite + Unpin + Send + 'static,
    endpoint: &str,
    host: &str,
    secret: Option<&str>,
) -> Result<hyper::body::Incoming, String> {
    ipc_request(stream, hyper::Method::GET, endpoint, host, secret, None, DEFAULT_REQ_TIMEOUT).await
}

async fn ipc_request(
    stream: impl AsyncRead + AsyncWrite + Unpin + Send + 'static,
    method: hyper::Method,
    endpoint: &str,
    host: &str,
    secret: Option<&str>,
    json_body: Option<bytes::Bytes>,
    timeout: Duration,
) -> Result<hyper::body::Incoming, String> {
    let (mut sender, conn) =
        hyper::client::conn::http1::handshake(hyper_util::rt::TokioIo::new(stream))
            .await
            .map_err(|e| e.to_string())?;
    tokio::spawn(async move {
        let _ = conn.await;
    });
    let mut request = hyper::Request::builder()
        .method(method)
        .uri(endpoint)
        .header("Host", host);
    if let Some(secret) = secret {
        request = request.header("Authorization", format!("Bearer {secret}"));
    }
    let body = match json_body {
        Some(payload) if !payload.is_empty() => {
            request = request.header("Content-Type", "application/json");
            http_body_util::Full::new(payload)
        }
        _ => http_body_util::Full::new(bytes::Bytes::new()),
    };
    let request = request.body(body).map_err(|e| e.to_string())?;
    let response = tokio::time::timeout(timeout, sender.send_request(request))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("controller HTTP {}", response.status()));
    }
    Ok(response.into_body())
}

/// Reads a top-level (column 0) scalar: plain, 'single' ('' escape) or "double" (\\ \" escapes).
/// Mihomo configs written by GUI clients keep these keys as flat scalars; nested keys are ignored.
fn top_level_scalar(content: &str, key: &str) -> Option<String> {
    let line = content
        .lines()
        .find_map(|l| l.strip_prefix(key)?.strip_prefix(':'))?;
    let v = line.trim_start();
    let out = if let Some(rest) = v.strip_prefix('\'') {
        let mut out = String::new();
        let mut chars = rest.chars().peekable();
        loop {
            match chars.next()? {
                '\'' if chars.peek() == Some(&'\'') => {
                    chars.next();
                    out.push('\'');
                }
                '\'' => break out,
                c => out.push(c),
            }
        }
    } else if let Some(rest) = v.strip_prefix('"') {
        let mut out = String::new();
        let mut chars = rest.chars();
        loop {
            match chars.next()? {
                '\\' => out.push(chars.next()?),
                '"' => break out,
                c => out.push(c),
            }
        }
    } else {
        let end = v.find(" #").unwrap_or(v.len());
        v[..end].trim().to_string()
    };
    (!out.is_empty() && out != "~" && out != "null").then_some(out)
}

fn parse_clash_controller_yaml(content: &str) -> (Option<String>, Option<String>) {
    let controller = top_level_scalar(content, "external-controller");
    let secret = top_level_scalar(content, "secret");
    (
        controller.and_then(|s| {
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
        secret,
    )
}

/// `(external-controller, secret)` from the Clash Verge Rev profile (cached 5s).
async fn controller() -> (Option<String>, Option<String>) {
    type Controller = (Option<String>, Option<String>);
    static CACHE: tokio::sync::Mutex<Option<(Instant, Controller)>> =
        tokio::sync::Mutex::const_new(None);
    let mut cache = CACHE.lock().await;
    if let Some((_, found)) = cache
        .as_ref()
        .filter(|(at, _)| at.elapsed() < Duration::from_secs(5))
    {
        return found.clone();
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
    *cache = Some((Instant::now(), (address.clone(), secret.clone())));
    (address, secret)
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
async fn unix_socket_candidates() -> Vec<std::path::PathBuf> {
    use std::path::PathBuf;
    let mut paths = Vec::new();
    if let Some(uid) = current_uid().await {
        paths.push(PathBuf::from(format!(
            "/var/run/clash-verge-service/users/{uid}/verge-mihomo.sock"
        )));
    }
    paths.push(PathBuf::from("/tmp/verge/verge-mihomo.sock"));
    // Clash Party / Sparkle embed uid/pid in the socket name, so scan the temp dirs by prefix.
    for dir in [PathBuf::from("/tmp"), std::env::temp_dir()] {
        let Ok(mut rd) = tokio::fs::read_dir(&dir).await else {
            continue;
        };
        while let Ok(Some(entry)) = rd.next_entry().await {
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            if name.ends_with(".sock") && is_mihomo_ipc_name(&name) && !paths.contains(&path) {
                paths.push(path);
            }
        }
    }
    let mut existing = Vec::with_capacity(paths.len());
    for p in paths {
        if tokio::fs::try_exists(&p).await.unwrap_or(false) {
            existing.push(p);
        }
    }
    existing
}

#[cfg(windows)]
async fn pipe_candidates() -> Vec<String> {
    let mut pipes: Vec<String> = [r"\\.\pipe\verge-mihomo", r"\\.\pipe\Sparkle\mihomo"]
        .map(String::from)
        .to_vec();
    if let Ok(mut rd) = tokio::fs::read_dir(r"\\.\pipe\").await {
        while let Ok(Some(entry)) = rd.next_entry().await {
            let name = entry.file_name().to_string_lossy().into_owned();
            let leaf = name.rsplit('\\').next().unwrap_or(&name);
            if is_mihomo_ipc_name(leaf) || name.to_ascii_lowercase().starts_with("mihomoparty") {
                let full = format!(r"\\.\pipe\{name}");
                if !pipes.contains(&full) {
                    pipes.push(full);
                }
            }
        }
    }
    pipes
}

#[cfg(windows)]
async fn open_pipe(name: &str) -> Result<tokio::net::windows::named_pipe::NamedPipeClient, String> {
    const ERROR_PIPE_BUSY: i32 = 231;
    for attempt in 0..6u32 {
        match tokio::net::windows::named_pipe::ClientOptions::new().open(name) {
            Ok(client) => return Ok(client),
            Err(err) if err.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                tokio::time::sleep(Duration::from_millis(25 * u64::from(attempt + 1))).await;
            }
            Err(err) => return Err(err.to_string()),
        }
    }
    Err("named pipe busy".into())
}

async fn connect(
    ep: &Endpoint,
    method: hyper::Method,
    endpoint: &str,
    secret: Option<&str>,
    json_body: Option<bytes::Bytes>,
    timeout: Duration,
) -> Result<hyper::body::Incoming, String> {
    match ep {
        #[cfg(unix)]
        Endpoint::Unix(path) => {
            let stream =
                tokio::time::timeout(CONNECT_TIMEOUT, tokio::net::UnixStream::connect(path))
                    .await
                    .map_err(|e| e.to_string())?
                    .map_err(|e| e.to_string())?;
            ipc_request(stream, method, endpoint, "localhost", secret, json_body, timeout).await
        }
        #[cfg(windows)]
        Endpoint::Pipe(name) => {
            ipc_request(
                open_pipe(name).await?,
                method,
                endpoint,
                "localhost",
                secret,
                json_body,
                timeout,
            )
            .await
        }
        Endpoint::Managed(host) | Endpoint::Tcp(host) => {
            let stream = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(host.as_str()))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
            ipc_request(stream, method, endpoint, host, secret, json_body, timeout).await
        }
    }
}

async fn candidates(configured: Option<String>) -> Vec<Endpoint> {
    let mut out = Vec::new();
    #[cfg(unix)]
    out.extend(
        unix_socket_candidates()
            .await
            .into_iter()
            .map(Endpoint::Unix),
    );
    #[cfg(windows)]
    out.extend(pipe_candidates().await.into_iter().map(Endpoint::Pipe));
    out.extend(
        configured
            .into_iter()
            .chain(DEFAULT_TCP_CONTROLLERS.map(String::from))
            .map(Endpoint::Tcp),
    );
    out
}

/// GETs `endpoint` from the last working controller, re-discovering across clients on failure.
pub(super) async fn open(endpoint: &str) -> Result<(hyper::body::Incoming, &'static str), String> {
    open_with_timeout(endpoint, DEFAULT_REQ_TIMEOUT).await
}

pub(super) async fn open_with_timeout(
    endpoint: &str,
    req_timeout: Duration,
) -> Result<(hyper::body::Incoming, &'static str), String> {
    tokio::time::timeout(
        req_timeout + Duration::from_secs(5),
        discover(hyper::Method::GET, endpoint, None, req_timeout),
    )
    .await
    .map_err(|_| "controller discovery timed out")?
}

pub(super) async fn send_json(
    method: hyper::Method,
    endpoint: &str,
    payload: bytes::Bytes,
) -> Result<&'static str, String> {
    let (body, source) = tokio::time::timeout(
        Duration::from_secs(8),
        discover(method, endpoint, Some(payload), DEFAULT_REQ_TIMEOUT),
    )
    .await
    .map_err(|_| "controller discovery timed out")??;
    let _ = tokio::time::timeout(
        CONNECT_TIMEOUT,
        http_body_util::Limited::new(body, 64 * 1024).collect(),
    )
    .await;
    Ok(source)
}

async fn discover(
    method: hyper::Method,
    endpoint: &str,
    json_body: Option<bytes::Bytes>,
    req_timeout: Duration,
) -> Result<(hyper::body::Incoming, &'static str), String> {
    // Strict isolation: while our managed core owns a controller, never fall back to external
    // Clash clients (which would cause split-brain mode/node switches).
    if let Some((ep, secret)) = managed() {
        return connect(&ep, method, endpoint, Some(&secret), json_body, req_timeout)
            .await
            .map(|body| (body, ep.source()));
    }
    let (configured, secret) = controller().await;
    let token = |ep: &Endpoint| ep.token(configured.as_deref(), secret.as_deref());
    let mut tried = std::collections::HashSet::new();
    let cached = LAST_GOOD.lock().ok().and_then(|g| g.clone());
    if let Some(ep) = cached.as_ref() {
        if let Ok(body) =
            connect(ep, method.clone(), endpoint, token(ep), json_body.clone(), req_timeout).await
        {
            return Ok((body, ep.source()));
        }
        tried.insert(ep);
    }
    let mut last_err = "未发现 Mihomo 控制器".to_string();
    let candidates = candidates(configured.clone()).await;
    for ep in &candidates {
        if !tried.insert(ep) {
            continue;
        }
        match connect(ep, method.clone(), endpoint, token(ep), json_body.clone(), req_timeout).await {
            Ok(body) => {
                let source = ep.source();
                remember(Some(ep.to_owned()));
                return Ok((body, source));
            }
            Err(e) => last_err = e,
        }
    }
    remember(None);
    Err(last_err)
}

pub(super) async fn get_typed<T: DeserializeOwned>(
    endpoint: &str,
) -> Result<(T, &'static str), String> {
    get_typed_with_timeout(endpoint, DEFAULT_REQ_TIMEOUT).await
}

pub(super) async fn get_typed_with_timeout<T: DeserializeOwned>(
    endpoint: &str,
    req_timeout: Duration,
) -> Result<(T, &'static str), String> {
    let (body, source) = open_with_timeout(endpoint, req_timeout).await?;
    let data = tokio::time::timeout(
        req_timeout.max(CONNECT_TIMEOUT),
        http_body_util::Limited::new(body, 32 * 1024 * 1024).collect(),
    )
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?
    .to_bytes();
    serde_json::from_slice(&data)
        .map(|v| (v, source))
        .map_err(|e| {
            // Something answered HTTP but is not a mihomo controller: rediscover next time.
            remember(None);
            e.to_string()
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn controller_yaml() {
        let ep = Endpoint::Tcp("127.0.0.1:9090".into());
        assert_eq!(ep.token(None, Some("secret")), None);
        assert_eq!(ep.token(Some("127.0.0.1:9097"), Some("secret")), None);
        assert_eq!(
            ep.token(Some("127.0.0.1:9090"), Some("secret")),
            Some("secret")
        );
        let (host, secret) = parse_clash_controller_yaml(
            "external-controller: '0.0.0.0:7890' # comment\nsecret: 'a#b:c'",
        );
        assert_eq!(host.as_deref(), Some("127.0.0.1:7890"));
        assert_eq!(secret.as_deref(), Some("a#b:c"));
        assert_eq!(
            parse_clash_controller_yaml("nested: {secret: nope}\ndns:\n  secret: nope2"),
            (None, None)
        );
        assert_eq!(
            parse_clash_controller_yaml(
                "external-controller: 127.0.0.1:9097 # gui\nsecret: \"q\\\"x\"\n"
            ),
            (Some("127.0.0.1:9097".into()), Some("q\"x".into()))
        );
        assert_eq!(
            parse_clash_controller_yaml("secret: ''\nsecret-x: y").1,
            None
        );
    }

    #[test]
    fn managed_controller_carries_its_own_secret_and_source() {
        assert!(set_managed_controller(Some(("127.0.0.1:41000".into(), "s".into()))));
        assert!(!set_managed_controller(Some(("127.0.0.1:41000".into(), "s".into()))));
        assert!(is_managed_active());
        let (ep, secret) = managed().unwrap();
        assert_eq!((ep.source(), secret.as_str()), ("managed-core", "s"));
        assert_eq!(ep.token(Some("127.0.0.1:41000"), Some("verge")), None);
        assert!(set_managed_controller(None));
        assert!(!is_managed_active());
        assert!(managed().is_none());
    }

    #[tokio::test]
    async fn managed_controller_never_falls_back_to_external_clients() {
        // Bind then drop an ephemeral port so connecting fails immediately.
        let sock = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = sock.local_addr().unwrap().to_string();
        drop(sock);
        set_managed_controller(Some((addr, "secret".into())));
        let res = discover(hyper::Method::GET, "/configs", None, Duration::from_millis(300)).await;
        set_managed_controller(None);
        assert!(res.is_err(), "managed core must fail closed instead of talking to external Clash");
    }

    #[test]
    fn recognizes_known_client_ipc_names() {
        for name in [
            "verge-mihomo.sock",
            "mihomo-party-501-4242.sock",
            "sparkle-mihomo-api-1.sock",
            "Mihomo",
        ] {
            assert!(is_mihomo_ipc_name(name), "{name}");
        }
        assert!(!is_mihomo_ipc_name("com.apple.launchd.sock"));
    }
}
