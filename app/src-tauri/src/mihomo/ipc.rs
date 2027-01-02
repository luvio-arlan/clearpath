use crate::platform::{clash_verge_config_dir, local_ipc};
use http_body_util::BodyExt;
use serde::de::DeserializeOwned;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;

const IPC_NAME_PREFIXES: [&str; 4] = ["verge-mihomo", "mihomo-party", "sparkle-mihomo", "mihomo"];
const DEFAULT_TCP_CONTROLLERS: [&str; 2] = ["127.0.0.1:9097", "127.0.0.1:9090"];
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
pub(super) const DEFAULT_REQ_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_POOLED_CONNS: usize = 4;

type PooledSender = hyper::client::conn::http1::SendRequest<http_body_util::Full<bytes::Bytes>>;
static CONN_POOL: Mutex<Vec<(Endpoint, PooledSender)>> = Mutex::new(Vec::new());

fn clear_pool() {
    if let Ok(mut pool) = CONN_POOL.lock() { pool.clear(); }
}

fn take_pooled(ep: &Endpoint) -> Option<PooledSender> {
    let mut pool = CONN_POOL.lock().ok()?;
    pool.retain(|(_, s)| !s.is_closed());
    let pos = pool.iter().position(|(k, _)| k == ep)?;
    Some(pool.swap_remove(pos).1)
}

fn return_pooled(ep: Endpoint, sender: PooledSender) {
    if sender.is_closed() { return; }
    if let Ok(mut pool) = CONN_POOL.lock() {
        pool.retain(|(_, s)| !s.is_closed());
        if pool.len() < MAX_POOLED_CONNS { pool.push((ep, sender)); }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Endpoint {
    Managed(String),
    Local(local_ipc::LocalEndpoint),
    Tcp(String),
}

impl Endpoint {
    fn token<'a>(&self, configured: Option<&str>, secret: Option<&'a str>) -> Option<&'a str> {
        secret.filter(|_| matches!(self, Self::Tcp(host) if Some(host.as_str()) == configured))
    }
    fn source(&self) -> &'static str {
        match self {
            Self::Managed(_) => "managed-core",
            Self::Local(_) => local_ipc::SOURCE,
            Self::Tcp(_) => "http-api",
        }
    }
    fn host_header(&self) -> &str {
        match self {
            Self::Managed(h) | Self::Tcp(h) => h.as_str(),
            Self::Local(_) => "localhost",
        }
    }
}

static LAST_GOOD: Mutex<Option<Endpoint>> = Mutex::new(None);
static MANAGED: Mutex<Option<(String, String)>> = Mutex::new(None);

pub(super) fn has_known_controller() -> bool {
    is_managed_active() || LAST_GOOD.lock().is_ok_and(|g| g.is_some())
}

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
    if ep.is_none() {
        clear_pool();
    }
    if let Ok(mut g) = LAST_GOOD.lock() {
        *g = ep;
    }
}

fn is_mihomo_ipc_name(name: &str) -> bool {
    IPC_NAME_PREFIXES.iter().any(|prefix| {
        name.as_bytes().get(..prefix.len()).is_some_and(|head| head.eq_ignore_ascii_case(prefix.as_bytes()))
    })
}

fn build_request(
    method: hyper::Method,
    endpoint: &str,
    host: &str,
    secret: Option<&str>,
    json_body: Option<bytes::Bytes>,
) -> Result<hyper::Request<http_body_util::Full<bytes::Bytes>>, String> {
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
    request.body(body).map_err(|_| "构造内核控制请求失败".to_string())
}

enum SendErr {
    Transport(String),
    Final(String),
}

impl SendErr {
    fn into_string(self) -> String {
        match self {
            Self::Transport(msg) | Self::Final(msg) => msg,
        }
    }

    fn is_retryable(&self, method: &hyper::Method) -> bool {
        matches!(self, Self::Transport(_))
            && matches!(*method, hyper::Method::GET | hyper::Method::HEAD)
    }
}

async fn send_on_sender(
    sender: &mut PooledSender,
    method: hyper::Method,
    endpoint: &str,
    host: &str,
    secret: Option<&str>,
    json_body: Option<bytes::Bytes>,
    timeout: Duration,
) -> Result<hyper::body::Incoming, SendErr> {
    sender
        .ready()
        .await
        .map_err(|_| SendErr::Transport("代理内核连接已断开".to_string()))?;
    let request = build_request(method, endpoint, host, secret, json_body)
        .map_err(SendErr::Final)?;
    let response = tokio::time::timeout(timeout, sender.send_request(request))
        .await
        .map_err(|_| SendErr::Final("代理内核响应超时".to_string()))?
        .map_err(|_| SendErr::Transport("代理内核连接已断开".to_string()))?;
    if !response.status().is_success() {
        return Err(SendErr::Final(format!(
            "代理内核返回 HTTP {}",
            response.status().as_u16()
        )));
    }
    Ok(response.into_body())
}

async fn handshake_stream(
    stream: impl AsyncRead + AsyncWrite + Unpin + Send + 'static,
) -> Result<PooledSender, String> {
    let (sender, conn) =
        hyper::client::conn::http1::handshake(hyper_util::rt::TokioIo::new(stream))
            .await
            .map_err(|_| "代理内核控制器握手失败".to_string())?;
    tokio::spawn(async move {
        let _ = conn.await;
    });
    Ok(sender)
}

#[cfg(test)]
pub(super) async fn ipc_response(
    stream: impl AsyncRead + AsyncWrite + Unpin + Send + 'static,
    endpoint: &str,
    host: &str,
    secret: Option<&str>,
) -> Result<hyper::body::Incoming, String> {
    let mut sender = handshake_stream(stream).await?;
    send_on_sender(&mut sender, hyper::Method::GET, endpoint, host, secret, None, DEFAULT_REQ_TIMEOUT)
        .await
        .map_err(SendErr::into_string)
}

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
async fn open_sender(ep: &Endpoint) -> Result<PooledSender, String> {
    match ep {
        Endpoint::Local(local) => handshake_stream(local_ipc::connect(local, CONNECT_TIMEOUT).await?).await,
        Endpoint::Managed(host) | Endpoint::Tcp(host) => {
            let stream = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(host.as_str()))
                .await
                .map_err(|_| "连接本地代理内核超时".to_string())?
                .map_err(|_| "代理内核尚未就绪或连接被拒绝".to_string())?;
            let _ = stream.set_nodelay(true);
            handshake_stream(stream).await
        }
    }
}

async fn connect(
    ep: &Endpoint,
    method: hyper::Method,
    endpoint: &str,
    secret: Option<&str>,
    json_body: Option<bytes::Bytes>,
    timeout: Duration,
    use_pool: bool,
) -> Result<(hyper::body::Incoming, Option<(Endpoint, PooledSender)>), String> {
    let host = ep.host_header();
    if use_pool {
        if let Some(mut sender) = take_pooled(ep) {
            match send_on_sender(
                &mut sender,
                method.clone(),
                endpoint,
                host,
                secret,
                json_body.clone(),
                timeout,
            )
            .await
            {
                Ok(body) => return Ok((body, Some((ep.clone(), sender)))),
                Err(err) if err.is_retryable(&method) => {}
                Err(err) => return Err(err.into_string()),
            }
        }
    }
    let mut sender = open_sender(ep).await?;
    let body = send_on_sender(&mut sender, method, endpoint, host, secret, json_body, timeout)
        .await
        .map_err(SendErr::into_string)?;
    Ok((body, use_pool.then(|| (ep.clone(), sender))))
}

async fn candidates(configured: Option<String>) -> Vec<Endpoint> {
    let mut out = Vec::new();
    out.extend(local_ipc::candidates(is_mihomo_ipc_name).await.into_iter().map(Endpoint::Local));
    out.extend(
        configured
            .into_iter()
            .chain(DEFAULT_TCP_CONTROLLERS.map(String::from))
            .map(Endpoint::Tcp),
    );
    out
}

pub(super) async fn open(endpoint: &str) -> Result<(hyper::body::Incoming, &'static str), String> {
    let (body, _, source) = tokio::time::timeout(
        DEFAULT_REQ_TIMEOUT + Duration::from_secs(5),
        discover(hyper::Method::GET, endpoint, None, DEFAULT_REQ_TIMEOUT, false),
    )
    .await
    .map_err(|_| "连接本地代理内核超时")??;
    Ok((body, source))
}

async fn open_pooled_with_timeout(
    endpoint: &str,
    req_timeout: Duration,
) -> Result<(hyper::body::Incoming, Option<(Endpoint, PooledSender)>, &'static str), String> {
    tokio::time::timeout(
        req_timeout + Duration::from_secs(5),
        discover(hyper::Method::GET, endpoint, None, req_timeout, true),
    )
    .await
    .map_err(|_| "连接本地代理内核超时")?
}

pub(super) async fn send_json(
    method: hyper::Method,
    endpoint: &str,
    payload: bytes::Bytes,
) -> Result<&'static str, String> {
    send_json_with_timeout(method, endpoint, payload, DEFAULT_REQ_TIMEOUT).await
}

pub(super) async fn send_json_with_timeout(
    method: hyper::Method,
    endpoint: &str,
    payload: bytes::Bytes,
    req_timeout: Duration,
) -> Result<&'static str, String> {
    let (body, pooled, source) = tokio::time::timeout(
        req_timeout + Duration::from_secs(5),
        discover(method, endpoint, Some(payload), req_timeout, true),
    )
    .await
    .map_err(|_| "连接本地代理内核超时")??;
    let drained = tokio::time::timeout(
        CONNECT_TIMEOUT,
        http_body_util::Limited::new(body, 64 * 1024).collect(),
    )
    .await
    .is_ok_and(|r| r.is_ok());
    if drained {
        if let Some((ep, sender)) = pooled {
            return_pooled(ep, sender);
        }
    }
    Ok(source)
}

async fn discover(
    method: hyper::Method,
    endpoint: &str,
    json_body: Option<bytes::Bytes>,
    req_timeout: Duration,
    use_pool: bool,
) -> Result<(hyper::body::Incoming, Option<(Endpoint, PooledSender)>, &'static str), String> {
    if let Some((ep, secret)) = managed() {
        return connect(&ep, method, endpoint, Some(&secret), json_body, req_timeout, use_pool)
            .await
            .map(|(body, pooled)| (body, pooled, ep.source()));
    }
    let (configured, secret) = controller().await;
    let token = |ep: &Endpoint| ep.token(configured.as_deref(), secret.as_deref());
    let mut tried = std::collections::HashSet::new();
    let cached = LAST_GOOD.lock().ok().and_then(|g| g.clone());
    if let Some(ep) = cached.as_ref() {
        if let Ok((body, pooled)) =
            connect(ep, method.clone(), endpoint, token(ep), json_body.clone(), req_timeout, use_pool).await
        {
            return Ok((body, pooled, ep.source()));
        }
        tried.insert(ep);
    }
    let mut last_err = "未发现 Mihomo 控制器".to_string();
    let candidates = candidates(configured.clone()).await;
    for ep in &candidates {
        if !tried.insert(ep) {
            continue;
        }
        match connect(ep, method.clone(), endpoint, token(ep), json_body.clone(), req_timeout, use_pool).await {
            Ok((body, pooled)) => {
                let source = ep.source();
                remember(Some(ep.to_owned()));
                return Ok((body, pooled, source));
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
    get_decoded(endpoint, req_timeout, |data| serde_json::from_slice(data)).await
}

/// 单帧直接借用 Hyper 的缓冲，多帧边读边释放，避免整批分片和拼接结果同时驻留。
async fn read_json_body<B>(body: B, limit: usize, hint: Option<&AtomicUsize>) -> Result<bytes::Bytes, ()>
where
    B: hyper::body::Body<Data = bytes::Bytes> + Unpin,
    B::Error: Into<Box<dyn std::error::Error + Send + Sync>>,
{
    let expected = body.size_hint().exact()
        .and_then(|n| usize::try_from(n).ok())
        .filter(|n| *n <= limit);
    let mut body = http_body_util::Limited::new(body, limit);
    let mut first: Option<bytes::Bytes> = None;
    let mut joined = Vec::new();
    while let Some(frame) = body.frame().await {
        let Ok(chunk) = frame.map_err(|_| ())?.into_data() else { continue };
        if chunk.is_empty() {
            continue;
        }
        if joined.is_empty() {
            let Some(start) = first.take() else {
                first = Some(chunk);
                continue;
            };
            // 分块传输没有精确长度，仅复用上一次的字节数。异常大响应也限制预留量。
            let capacity = expected.unwrap_or_else(|| {
                hint.map_or(0, |n| n.load(Ordering::Relaxed).saturating_add(16 * 1024))
            }).min(limit).min(4 * 1024 * 1024);
            joined.reserve_exact(capacity.max(start.len() + chunk.len()));
            joined.extend_from_slice(&start);
        }
        if joined.len() + chunk.len() > joined.capacity() {
            // 未提供 Content-Length 时限制每次预留的空闲空间，仍由 Limited 强制总上限。
            let growth = (joined.capacity() / 2).clamp(32 * 1024, 4 * 1024 * 1024);
            joined.reserve_exact(growth.max(chunk.len()).min(limit - joined.len()));
        }
        joined.extend_from_slice(&chunk);
    }
    let data = first.unwrap_or_else(|| joined.into());
    if let Some(size) = hint {
        size.store(data.len(), Ordering::Relaxed);
    }
    Ok(data)
}

pub(super) async fn get_decoded<T>(
    endpoint: &str,
    req_timeout: Duration,
    decode: impl FnOnce(&[u8]) -> serde_json::Result<T>,
) -> Result<(T, &'static str), String> {
    static PROXY_BYTES: AtomicUsize = AtomicUsize::new(0);
    static CONNECTION_BYTES: AtomicUsize = AtomicUsize::new(0);
    let hint = match endpoint {
        "/proxies" => Some(&PROXY_BYTES),
        "/connections" => Some(&CONNECTION_BYTES),
        _ => None,
    };
    let (body, pooled, source) = open_pooled_with_timeout(endpoint, req_timeout).await?;
    let data = tokio::time::timeout(
        req_timeout.max(CONNECT_TIMEOUT),
        read_json_body(body, 32 * 1024 * 1024, hint),
    )
    .await
    .map_err(|_| "读取代理内核响应超时".to_string())?
    .map_err(|_| "读取代理内核响应失败".to_string())?;
    if let Some((ep, sender)) = pooled {
        return_pooled(ep, sender);
    }
    decode(&data)
        .map(|v| (v, source))
        .map_err(|_| {
            remember(None);
            "代理内核响应格式异常".to_string()
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn json_body_borrows_single_frames_and_bounds_fragmented_responses() {
        use bytes::Bytes;
        use http_body_util::{Full, StreamBody};
        use hyper::body::Frame;

        let single = Bytes::from_static(br#"{"ok":1}"#);
        let result = read_json_body(Full::new(single.clone()), single.len(), None).await.unwrap();
        assert_eq!(result.as_ptr(), single.as_ptr());
        let split = || {
            let frames = [
                Frame::data(Bytes::new()),
                Frame::data(single.slice(..2)),
                Frame::data(single.slice(2..6)),
                Frame::data(single.slice(6..)),
                Frame::trailers(hyper::HeaderMap::new()),
            ];
            StreamBody::new(futures_util::stream::iter(frames.map(Ok::<_, std::io::Error>)))
        };
        let hint = AtomicUsize::new(usize::MAX);
        assert_eq!(read_json_body(split(), single.len(), Some(&hint)).await.unwrap(), single);
        assert_eq!(hint.load(Ordering::Relaxed), single.len());
        assert!(read_json_body(split(), single.len() - 1, Some(&hint)).await.is_err());
        assert_eq!(hint.load(Ordering::Relaxed), single.len());
        let broken = StreamBody::new(futures_util::stream::iter([
            Ok(Frame::data(single)),
            Err(std::io::Error::other("interrupted")),
        ]));
        assert!(read_json_body(broken, 1024, None).await.is_err());
    }

    #[tokio::test]
    async fn response_size_hint_never_truncates_larger_or_smaller_samples() {
        use bytes::Bytes;
        use http_body_util::StreamBody;
        use hyper::body::Frame;

        let hint = AtomicUsize::new(0);
        let sample: Vec<u8> = (0..700_001).map(|i| (i % 251) as u8).collect();
        for size in [17_001, sample.len(), 21_020] {
            let frames = sample[..size].chunks(8192).map(|part| {
                Ok::<_, std::io::Error>(Frame::data(Bytes::copy_from_slice(part)))
            });
            let body = StreamBody::new(futures_util::stream::iter(frames));
            let received = read_json_body(body, sample.len(), Some(&hint)).await.unwrap();
            assert_eq!(&received[..], &sample[..size]);
            assert_eq!(hint.load(Ordering::Relaxed), size);
        }
    }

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

    // Controller switches clear the shared idle pool. Keep those tests independent.
    static POOL_TEST: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    #[tokio::test]
    async fn managed_controller_is_isolated_and_fails_closed() {
        let _guard = POOL_TEST.lock().await;
        assert!(set_managed_controller(Some(("127.0.0.1:41000".into(), "s".into()))));
        assert!(!set_managed_controller(Some(("127.0.0.1:41000".into(), "s".into()))));
        assert!(is_managed_active());
        let (ep, secret) = managed().unwrap();
        assert_eq!((ep.source(), secret.as_str()), ("managed-core", "s"));
        assert_eq!(ep.token(Some("127.0.0.1:41000"), Some("verge")), None);

        let sock = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = sock.local_addr().unwrap().to_string();
        drop(sock);
        set_managed_controller(Some((addr, "secret".into())));
        let err = discover(hyper::Method::GET, "/configs", None, Duration::from_millis(300), true)
            .await
            .unwrap_err();
        assert!(err.contains("代理内核"), "unexpected managed error: {err}");

        assert!(set_managed_controller(None));
        assert!(!is_managed_active());
        assert!(managed().is_none());
    }

    #[tokio::test]
    async fn controller_bursts_reuse_single_tcp_connection() {
        let _guard = POOL_TEST.lock().await;
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let accepts = std::sync::Arc::new(AtomicUsize::new(0));
        let acc = std::sync::Arc::clone(&accepts);
        let srv = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                acc.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(async move {
                    let mut rd = BufReader::new(stream);
                    loop {
                        let mut line = String::new();
                        if rd.read_line(&mut line).await.unwrap_or(0) == 0 { break; }
                        while line != "\r\n" {
                            line.clear();
                            if rd.read_line(&mut line).await.unwrap_or(0) == 0 { return; }
                        }
                        if rd.get_mut().write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\n\r\n{\"ok\":1}").await.is_err() { break; }
                    }
                });
            }
        });
        let ep = Endpoint::Tcp(addr);
        // Five back-to-back batches, without retries in the test driver.
        for _ in 0..(5 * 728) {
            let (body, pooled) = connect(&ep, hyper::Method::GET, "/version", None, None, Duration::from_secs(2), true).await.unwrap();
            assert_eq!(&body.collect().await.unwrap().to_bytes()[..], br#"{"ok":1}"#);
            let (p_ep, p_sender) = pooled.unwrap();
            return_pooled(p_ep, p_sender);
        }
        assert_eq!(accepts.load(Ordering::SeqCst), 1);
        clear_pool();
        srv.abort();
    }

    #[test]
    fn recognizes_known_client_ipc_names() {
        for name in ["verge-mihomo.sock", "mihomo-party-501-4242.sock", "sparkle-mihomo-api-1.sock", "Mihomo", "VERGE-MiHoMo-自建.sock"] {
            assert!(is_mihomo_ipc_name(name), "{name}");
        }
        assert!(!is_mihomo_ipc_name("com.apple.launchd.sock"));
        assert!(!is_mihomo_ipc_name("miho自建.sock"));
    }
}
