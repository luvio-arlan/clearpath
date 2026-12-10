use super::ipc;
use http_body_util::BodyExt;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::sync::{watch, Notify};

const RECONNECT_MIN: Duration = Duration::from_secs(2);
const RECONNECT_MAX: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Debug)]
pub struct LiveTrafficSample {
    pub updated_at: Instant,
    pub wall_ms: i64,
    pub up_bps: u64,
    pub down_bps: u64,
    pub up_total: u64,
    pub down_total: u64,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LiveTrafficEvent {
    pub ts: i64,
    pub down_bps: u64,
    pub up_bps: u64,
}

impl LiveTrafficSample {
    pub fn to_event(self) -> LiveTrafficEvent {
        LiveTrafficEvent {
            ts: self.wall_ms,
            down_bps: self.down_bps,
            up_bps: self.up_bps,
        }
    }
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

static LIVE_TRAFFIC_TX: OnceLock<watch::Sender<Option<LiveTrafficSample>>> = OnceLock::new();
static TRAFFIC_STREAM_STARTED: OnceLock<()> = OnceLock::new();
static RECONNECT_NOTIFY: OnceLock<Notify> = OnceLock::new();

fn reconnect_notify() -> &'static Notify {
    RECONNECT_NOTIFY.get_or_init(Notify::new)
}

pub fn reconnect_traffic_stream() {
    if let Some(tx) = LIVE_TRAFFIC_TX.get() {
        tx.send_if_modified(|v| v.take().is_some());
    }
    reconnect_notify().notify_waiters();
}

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
            wall_ms: chrono::Utc::now().timestamp_millis(),
            up_bps: frame.up,
            down_bps: frame.down,
            up_total: frame.up_total,
            down_total: frame.down_total,
        };
        live_traffic_tx().send_replace(Some(sample));
    }
}

pub(super) async fn stream_traffic(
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

pub fn ensure_traffic_stream() {
    TRAFFIC_STREAM_STARTED.get_or_init(|| {
        let _ = live_traffic_tx();
        let notify = reconnect_notify();
        tokio::spawn(async move {
            let mut backoff = RECONNECT_MIN;
            loop {
                let mut connected = false;
                let mut switched = false;
                tokio::select! {
                    res = ipc::open("/traffic") => {
                        if let Ok((body, _)) = res {
                            tokio::select! {
                                _ = stream_traffic(body, &mut connected) => {}
                                () = notify.notified() => { switched = true; }
                            }
                        }
                    }
                    () = notify.notified() => { switched = true; }
                }
                live_traffic_tx().send_if_modified(|v| v.take().is_some());
                if switched {
                    backoff = RECONNECT_MIN;
                    continue;
                }
                if connected {
                    backoff = RECONNECT_MIN;
                }
                tokio::select! {
                    () = tokio::time::sleep(backoff) => {
                        backoff = (backoff * 2).min(RECONNECT_MAX);
                    }
                    () = notify.notified() => {
                        backoff = RECONNECT_MIN;
                    }
                }
            }
        });
    });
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
        let body = ipc::ipc_response(client, "/traffic", "localhost", Some("test"))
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
        let ev = serde_json::to_value(sample.to_event()).unwrap();
        assert_eq!((ev["upBps"].as_u64(), ev["downBps"].as_u64()), (Some(12), Some(34)));
        assert!(ev["ts"].as_i64().unwrap() > 0);
    }

}
