//! One explicit client request. No listening port, root certificate, traffic hook or persistence.
use crate::ai_bridge::commands::require_main;
use futures_util::StreamExt;
use reqwest::Url;
use serde::Serialize;
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::sync::oneshot;
use tokio_tungstenite::tungstenite::{protocol::WebSocketConfig, Error as WsError, Message};

const LIMIT: usize = 1024 * 1024;
const WINDOW: Duration = Duration::from_secs(12);
const HANDSHAKE: Duration = Duration::from_secs(5);
static ACTIVE: Mutex<Option<(u32, oneshot::Sender<()>)>> = Mutex::new(None);

fn target(raw: &str) -> Result<Url, String> {
    let invalid = "请输入完整的测试地址，不含凭据、查询参数或片段";
    if raw.len() > 2048
        || raw.contains(['@', '\\', '?', '#'])
        || raw.chars().any(char::is_whitespace)
    {
        return Err(invalid.into());
    }
    let mut url = Url::parse(raw).map_err(|_| invalid)?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.port() == Some(0)
        || !raw
            .to_ascii_lowercase()
            .starts_with(&format!("{}://", url.scheme()))
    {
        return Err(invalid.into());
    }
    let host = url.host_str().ok_or(invalid)?;
    match url.scheme() {
        "https" | "wss" => {}
        "http" | "ws" if host == "localhost" => {
            url.set_ip_host(std::net::Ipv4Addr::LOCALHOST.into())
                .map_err(|_| invalid)?;
        }
        "http" | "ws"
            if host
                .trim_matches(['[', ']'])
                .parse::<std::net::IpAddr>()
                .is_ok_and(|ip| ip.is_loopback()) => {}
        _ => return Err("仅支持 HTTPS、WSS 或本机回环 HTTP、WS".into()),
    }
    Ok(url)
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Sample {
    kind: &'static str,
    status: u16,
    version: &'static str,
    headers_ms: u64,
    first_ms: Option<u64>,
    duration_ms: u64,
    bytes: usize,
    count: usize,
    close_code: Option<u16>,
    end: &'static str,
    events: Vec<Event>,
}

#[derive(Serialize)]
struct Event {
    ms: u64,
    kind: &'static str,
    bytes: usize,
}

impl Sample {
    fn mark(&mut self, kind: &'static str, bytes: usize, start: Instant) {
        let ms = start.elapsed().as_millis() as u64;
        self.first_ms.get_or_insert(ms);
        self.count += 1;
        if self.events.len() < 40 {
            self.events.push(Event { ms, kind, bytes });
        }
    }

    fn accept(&mut self, len: usize) -> usize {
        let n = len.min(LIMIT - self.bytes);
        self.bytes += n;
        if self.bytes == LIMIT {
            self.end = "limit";
        }
        n
    }
}

// Retain at most the field prefix, never event data. A stream can split a CRLF,
// the UTF-8 BOM or a field name at any transport boundary.
#[derive(Default)]
struct Sse {
    prefix: Vec<u8>,
    line: usize,
    bytes: usize,
    cr: bool,
    data: bool,
    first: bool,
}

impl Sse {
    fn feed(&mut self, input: &[u8], sample: &mut Sample, start: Instant) {
        for &c in input {
            let was_cr = self.cr;
            self.cr = c == b'\r';
            if was_cr && c == b'\n' {
                continue;
            }
            if !matches!(c, b'\r' | b'\n') {
                if self.prefix.len() < 8 {
                    self.prefix.push(c);
                }
                self.line += 1;
                continue;
            }
            let field = if !self.first {
                self.prefix
                    .strip_prefix(b"\xef\xbb\xbf")
                    .unwrap_or(&self.prefix)
            } else {
                &self.prefix
            };
            self.first = true;
            if field.is_empty() {
                if self.data {
                    sample.mark("event", self.bytes, start);
                }
                self.data = false;
                self.bytes = 0;
            } else {
                self.data |= field == b"data" || field.starts_with(b"data:");
                self.bytes += self.line;
            }
            self.prefix.clear();
            self.line = 0;
        }
    }
}

async fn http(url: Url, s: &mut Sample, start: Instant) -> Result<(), String> {
    let client = crate::platform::http::client_builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(HANDSHAKE)
        .build()
        .map_err(|_| "客户端初始化失败")?;
    let mut response = tokio::time::timeout(HANDSHAKE, client.get(url).send())
        .await
        .map_err(|_| "等待响应头超时")?
        .map_err(|_| "连接失败，请检查地址、网络或 TLS 证书")?;
    s.headers_ms = start.elapsed().as_millis() as u64;
    s.status = response.status().as_u16();
    s.version = match response.version() {
        reqwest::Version::HTTP_2 => "HTTP/2",
        reqwest::Version::HTTP_10 => "HTTP/1.0",
        _ => "HTTP/1.1",
    };
    let stream = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("text/event-stream"));
    if stream {
        s.kind = "SSE";
    }
    let mut sse = Sse::default();
    while s.bytes < LIMIT {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                let n = s.accept(chunk.len());
                if stream {
                    sse.feed(&chunk[..n], s, start);
                } else if n > 0 {
                    s.mark("chunk", n, start);
                }
            }
            Ok(None) => break,
            Err(_) => {
                s.end = "interrupted";
                break;
            }
        }
    }
    Ok(())
}

async fn websocket(url: Url, s: &mut Sample, start: Instant) -> Result<(), String> {
    let cfg = WebSocketConfig::default()
        .max_message_size(Some(LIMIT))
        .max_frame_size(Some(LIMIT));
    let result = tokio::time::timeout(
        HANDSHAKE,
        tokio_tungstenite::connect_async_with_config(url.as_str(), Some(cfg), true),
    )
    .await
    .map_err(|_| "等待 WebSocket 握手超时")?;
    s.headers_ms = start.elapsed().as_millis() as u64;
    s.version = "HTTP/1.1";
    let (mut socket, response) = match result {
        Ok(pair) => pair,
        Err(WsError::Http(r)) => {
            s.status = r.status().as_u16();
            s.end = "handshake";
            return Ok(());
        }
        Err(_) => return Err("WebSocket 握手失败，请检查地址或 TLS 证书".into()),
    };
    s.status = response.status().as_u16();
    while s.bytes < LIMIT && s.count < 4096 {
        let (kind, n) = match socket.next().await {
            Some(Ok(Message::Text(t))) => ("text", t.len()),
            Some(Ok(Message::Binary(b))) => ("binary", b.len()),
            Some(Ok(Message::Close(close))) => {
                s.close_code = close.map(|v| u16::from(v.code));
                let _ = socket.close(None).await;
                return Ok(());
            }
            Some(Ok(_)) => continue,
            Some(Err(WsError::Capacity(_))) => {
                s.end = "limit";
                return Ok(());
            }
            _ => {
                s.end = "interrupted";
                return Ok(());
            }
        };
        if s.accept(n) == n {
            s.mark(kind, n, start);
        }
    }
    s.end = "limit";
    Ok(())
}

async fn inspect(url: Url) -> Result<Sample, String> {
    let start = Instant::now();
    let kind = match url.scheme() {
        "https" => "HTTPS",
        "http" => "HTTP",
        _ => "WebSocket",
    };
    let mut sample = Sample {
        kind,
        end: "complete",
        ..Sample::default()
    };
    let result = tokio::time::timeout(WINDOW, async {
        if kind == "WebSocket" {
            websocket(url, &mut sample, start).await
        } else {
            http(url, &mut sample, start).await
        }
    })
    .await;
    match result {
        Ok(outcome) => outcome?,
        Err(_) => sample.end = "window",
    }
    sample.duration_ms = start.elapsed().as_millis() as u64;
    Ok(sample)
}

#[tauri::command]
pub(crate) async fn inspect_request(
    window: tauri::WebviewWindow,
    target_url: String,
    authorized: bool,
    id: u32,
) -> Result<Sample, String> {
    require_main(&window)?;
    if !authorized {
        return Err("请先确认测试授权".into());
    }
    let url = target(&target_url)?;
    let (tx, rx) = oneshot::channel();
    {
        let mut slot = ACTIVE.lock().unwrap_or_else(|p| p.into_inner());
        if slot.as_ref().is_some_and(|(_, tx)| !tx.is_closed()) {
            return Err("已有请求正在测试".into());
        }
        *slot = Some((id, tx));
    }
    tokio::select! {
        biased;
        _ = rx => Err("已停止测试".into()),
        result = inspect(url) => result,
    }
}

#[tauri::command]
pub(crate) fn stop_inspection(window: tauri::WebviewWindow, id: u32) -> Result<(), String> {
    require_main(&window)?;
    let mut slot = ACTIVE.lock().unwrap_or_else(|p| p.into_inner());
    if slot.as_ref().is_some_and(|(active, _)| *active == id) {
        slot.take();
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::SinkExt;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    #[test]
    fn no_plaintext_remote_no_credentials_or_query() {
        for raw in [
            "http://example.invalid/",
            "ws://example.invalid/",
            "https://a@demo.invalid/",
            "https://demo.invalid/?x",
            "ws://localhost:0/",
            "file:///tmp",
            "https://test.invalid/#s",
            "http://localhost.evil.invalid",
            "https://demo.invalid/\n",
        ] {
            assert!(target(raw).is_err());
        }
        for raw in [
            "https://example.invalid/",
            "wss://example.invalid/live",
            "http://localhost:9099",
            "ws://[::1]:8080",
        ] {
            assert!(target(raw).is_ok());
        }
    }

    #[test]
    fn every_sse_fragment_boundary_and_comments_are_safe() {
        let data =
            b"\xef\xbb\xbfdata: one\r\ndata: two\r\n\r\n: keepalive\n\ndata\r\rdata: incomplete";
        for width in 1..=data.len() {
            let mut s = Sample::default();
            let mut parser = Sse::default();
            for chunk in data.chunks(width) {
                parser.feed(chunk, &mut s, Instant::now());
            }
            assert_eq!(s.count, 2);
            assert_eq!(s.events.len(), 2);
            assert!(!serde_json::to_string(&s).unwrap().contains("one"));
        }
    }

    async fn fixture(response: Vec<u8>) -> Sample {
        let l = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let url = target(&format!("http://{}/test", l.local_addr().unwrap())).unwrap();
        tokio::spawn(async move {
            let (mut stream, _) = l.accept().await.unwrap();
            let mut buf = [0; 2048];
            let n = stream.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_lowercase();
            assert!(!req.contains("cookie:") && !req.contains("authorization:"));
            let _ = stream.write_all(&response).await;
        });
        inspect(url).await.unwrap()
    }

    #[tokio::test]
    async fn redirect_stream_and_cutoff_are_distinguished() {
        let redirect = fixture(
            b"HTTP/1.1 302 Found\r\nLocation: /other\r\nContent-Length: 0\r\n\r\n".to_vec(),
        )
        .await;
        assert_eq!(redirect.status, 302);
        let stream = fixture(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nSet-Cookie: private\r\n\r\ndata: private\n\ndata: other\n\n".to_vec()).await;
        assert_eq!((stream.kind, stream.count), ("SSE", 2));
        assert!(!serde_json::to_string(&stream).unwrap().contains("private"));
        let response = [b"HTTP/1.1 200 OK\r\n\r\n".to_vec(), vec![0; LIMIT + 1024]].concat();
        let large = fixture(response).await;
        assert_eq!((large.bytes, large.end), (LIMIT, "limit"));
        assert!(large.events.len() <= 40);
        let partial = fixture(b"HTTP/1.1 200 OK\r\nContent-Length: 18\r\n\r\nabc".to_vec()).await;
        assert_eq!(partial.end, "interrupted");
    }

    #[tokio::test]
    async fn passive_websocket_only_reports_message_metadata() {
        let l = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let url = target(&format!("ws://{}/", l.local_addr().unwrap())).unwrap();
        let task = tokio::spawn(async move {
            let (stream, _) = l.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            ws.send(Message::text("private")).await.unwrap();
            ws.send(Message::binary(vec![0, 1])).await.unwrap();
            ws.close(None).await.unwrap();
        });
        let v = inspect(url).await.unwrap();
        task.await.unwrap();
        assert_eq!((v.status, v.count, v.bytes), (101, 2, 9));
        assert_eq!(v.events[1].kind, "binary");
        assert!(!serde_json::to_string(&v).unwrap().contains("private"));
    }
}
