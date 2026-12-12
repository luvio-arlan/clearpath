use super::ipc;
use http_body_util::BodyExt;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

const CAP: usize = 1000;
const MAX_CHARS: usize = 600;
const IDLE_STOP: Duration = Duration::from_secs(30);
const TICK: Duration = Duration::from_secs(2);
const LEVELS: [&str; 4] = ["debug", "info", "warning", "error"];

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KernelLogEntry {
    pub seq: u64,
    pub ts: i64,
    pub level: &'static str,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KernelLogBatch {
    pub connected: bool,
    pub entries: Vec<KernelLogEntry>,
}

#[derive(Deserialize)]
struct Frame {
    #[serde(default, rename = "type")]
    level: String,
    #[serde(default)]
    payload: String,
}

struct LogState {
    stream_level: &'static str,
    generation: u64,
    running: bool,
    connected: bool,
    last_poll: Option<Instant>,
    next_seq: u64,
    entries: VecDeque<KernelLogEntry>,
}

static STATE: Mutex<LogState> = Mutex::new(LogState {
    stream_level: "info",
    generation: 0,
    running: false,
    connected: false,
    last_poll: None,
    next_seq: 1,
    entries: VecDeque::new(),
});

fn state() -> MutexGuard<'static, LogState> {
    STATE.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn rank(level: &str) -> Option<usize> {
    let level = if level.eq_ignore_ascii_case("warn") { "warning" } else { level };
    LEVELS.iter().position(|l| l.eq_ignore_ascii_case(level))
}

fn mask_urls(msg: &str) -> String {
    let mut out = String::with_capacity(msg.len());
    let mut rest = msg;
    while let Some(pos) = rest.find("://") {
        let start = rest[..pos]
            .char_indices()
            .rfind(|&(_, c)| !(c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')))
            .map_or(0, |(i, c)| i + c.len_utf8());
        let tail = &rest[pos + 3..];
        let end = pos + 3 + tail.find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | '`')).unwrap_or(tail.len());
        let url = rest[start..end].trim_end_matches([')', ',', ';', ':', '.', ']']);
        let scheme = &rest[start..pos];
        out.push_str(&rest[..start]);
        if start == pos {
            out.push_str("://");
            rest = tail;
            continue;
        }
        if scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https") {
            out.push_str(&crate::subscription::mask_url(url));
        } else {
            out.push_str(&format!("{scheme}://•••"));
        }
        rest = &rest[start + url.len()..];
    }
    out.push_str(rest);
    out
}

/// 内核日志可能带订阅链接、节点地址与本机路径：URL 只留主机，IP 打码，家目录折叠成 ~。
pub(crate) fn scrub(msg: &str) -> String {
    let mut text = crate::storage::log::redact(&mask_urls(msg));
    if let Some(home) = dirs::home_dir().and_then(|h| h.to_str().map(str::to_string)).filter(|h| h.len() > 1) {
        text = text.replace(&home, "~");
    }
    let flat = text.replace(['\r', '\n'], " ");
    match flat.char_indices().nth(MAX_CHARS) {
        Some((cut, _)) => format!("{}…", &flat[..cut]),
        None => flat,
    }
}

fn push_line(s: &mut LogState, line: &str, ts: i64) {
    let Ok(frame) = serde_json::from_str::<Frame>(line.trim()) else {
        return;
    };
    if frame.payload.is_empty() {
        return;
    }
    let level = LEVELS[rank(&frame.level).unwrap_or(1)];
    let entry = KernelLogEntry { seq: s.next_seq, ts, level, message: scrub(&frame.payload) };
    s.next_seq += 1;
    s.entries.push_back(entry);
    while s.entries.len() > CAP {
        s.entries.pop_front();
    }
}

fn should_stop(s: &LogState, generation: u64) -> bool {
    s.generation != generation || s.last_poll.is_none_or(|t| t.elapsed() > IDLE_STOP)
}

async fn pump(mut body: hyper::body::Incoming, generation: u64) {
    let mut pending = Vec::new();
    loop {
        match tokio::time::timeout(TICK, body.frame()).await {
            Err(_) => {
                if should_stop(&state(), generation) {
                    return;
                }
            }
            Ok(None | Some(Err(_))) => return,
            Ok(Some(Ok(frame))) => {
                let Ok(bytes) = frame.into_data() else { continue };
                let mut s = state();
                if should_stop(&s, generation) {
                    return;
                }
                s.connected = true;
                let ts = chrono::Utc::now().timestamp_millis();
                for piece in bytes.split_inclusive(|b| *b == b'\n') {
                    if pending.len() + piece.len() > 256 * 1024 {
                        pending.clear();
                        continue;
                    }
                    pending.extend_from_slice(piece);
                    if pending.ends_with(b"\n") {
                        if let Ok(line) = std::str::from_utf8(&pending) {
                            push_line(&mut s, line, ts);
                        }
                        pending.clear();
                    }
                }
            }
        }
    }
}

async fn run() {
    loop {
        let (generation, level) = {
            let mut s = state();
            if s.last_poll.is_none_or(|t| t.elapsed() > IDLE_STOP) {
                s.running = false;
                s.connected = false;
                s.stream_level = "info";
                return;
            }
            (s.generation, s.stream_level)
        };
        if let Ok((body, _)) = ipc::open(&format!("/logs?level={level}")).await {
            pump(body, generation).await;
        }
        let changed = {
            let mut s = state();
            s.connected = false;
            s.generation != generation
        };
        if !changed {
            tokio::time::sleep(TICK).await;
        }
    }
}

/// 只在有人查看时挂着 /logs 长连接：30 秒无人轮询即断开，之后再看再接上。
pub fn poll(after: u64, level: &str) -> Result<KernelLogBatch, String> {
    let want = rank(level).ok_or("日志级别无效")?;
    let mut s = state();
    s.last_poll = Some(Instant::now());
    if want == 0 && s.stream_level != "debug" {
        s.stream_level = "debug";
        s.generation += 1;
    }
    if !s.running {
        s.running = true;
        tokio::spawn(run());
    }
    let entries = s
        .entries
        .iter()
        .filter(|e| e.seq > after && rank(e.level).unwrap_or(1) >= want)
        .cloned()
        .collect();
    Ok(KernelLogBatch { connected: s.connected, entries })
}

pub fn reconnect() {
    let mut s = state();
    s.generation += 1;
    s.connected = false;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrub_masks_urls_ips_and_keeps_context() {
        let msg = r#"[Provider] sub pull error: Get "https://sub.example.com/api/v1/client?token=abc123": dial tcp 203.0.113.7:443: i/o timeout"#;
        let out = scrub(msg);
        assert!(!out.contains("abc123") && !out.contains("203.0.113.7"), "{out}");
        assert!(out.contains("https://sub.example.com/•••") && out.contains("203.x.x.x:443"), "{out}");
        assert_eq!(scrub("vless://uuid@1.2.3.4:443?x=1 bad"), "vless://••• bad");
        assert_eq!(scrub("[TCP] 127.0.0.1:5000 --> www.google.com:443 match Match using Proxy[HK]"), "[TCP] 127.x.x.x:5000 --> www.google.com:443 match Match using Proxy[HK]");
        assert_eq!(scrub("a :// b"), "a :// b");
        assert_eq!(scrub("更新：https://demo.example/a?token=abc"), "更新：https://demo.example/•••");
        assert_eq!(scrub("地址为vless://demo@host:443"), "地址为vless://•••");
        assert_eq!(scrub(&"x".repeat(MAX_CHARS + 5)).chars().count(), MAX_CHARS + 1);
    }

    #[tokio::test]
    async fn stream_decodes_chunked_lines_into_scrubbed_entries() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let (client, server) = tokio::io::duplex(4096);
        let peer = tokio::spawn(async move {
            let mut reader = BufReader::new(server);
            let mut headers = String::new();
            while !headers.ends_with("\r\n\r\n") {
                assert_ne!(reader.read_line(&mut headers).await.unwrap(), 0);
            }
            assert!(headers.starts_with("GET /logs?level=info HTTP/1.1\r\n"));
            let w = reader.get_mut();
            w.write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n").await.unwrap();
            for part in ["{\"type\":\"error\",\"payload\":\"dial 198.51.", "100.4:443 failed\"}\n{\"type\":\"info\",\"payload\":\"ok\"}\n"] {
                w.write_all(format!("{:x}\r\n{part}\r\n", part.len()).as_bytes()).await.unwrap();
            }
            w.write_all(b"0\r\n\r\n").await.unwrap();
        });
        let generation = {
            let mut s = state();
            s.last_poll = Some(Instant::now());
            s.generation
        };
        let body = ipc::ipc_response(client, "/logs?level=info", "localhost", None).await.unwrap();
        pump(body, generation).await;
        peer.await.unwrap();
        let batch = poll(0, "warning").unwrap();
        assert_eq!(batch.entries.iter().map(|e| (e.level, e.message.as_str())).collect::<Vec<_>>(), vec![("error", "dial 198.x.x.x:443 failed")]);
        assert!(poll(0, "verbose").is_err());
    }

    #[test]
    fn buffer_is_bounded_and_levels_rank() {
        let mut s = LogState { stream_level: "info", generation: 0, running: false, connected: false, last_poll: None, next_seq: 1, entries: VecDeque::new() };
        for i in 0..(CAP + 10) {
            push_line(&mut s, &format!(r#"{{"type":"warning","payload":"line {i}"}}"#), 0);
        }
        push_line(&mut s, "not json", 0);
        push_line(&mut s, r#"{"type":"info","payload":""}"#, 0);
        assert_eq!(s.entries.len(), CAP);
        assert_eq!(s.entries.front().map(|e| e.seq), Some(11));
        assert_eq!(s.entries.back().map(|e| (e.level, e.message.as_str())), Some(("warning", "line 1009")));
        assert_eq!((rank("WARN"), rank("debug"), rank("error"), rank("silent")), (Some(2), Some(0), Some(3), None));
        assert!(should_stop(&s, 0));
    }
}
