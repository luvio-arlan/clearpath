use crate::storage::ai_bridge::{load_bridge_file, save_bridge_file, BridgeFile};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::time::Duration;
use tauri::AppHandle;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};

pub const MAX_REQUEST_BYTES: u64 = 256 * 1024;
const CALL_TIMEOUT: Duration = Duration::from_secs(90);

static ENABLED: AtomicBool = AtomicBool::new(false);
static PORT: AtomicU16 = AtomicU16::new(0);

#[derive(Debug, Serialize, Deserialize)]
pub struct BridgeRequest {
    pub token: String,
    pub tool: String,
    #[serde(default)]
    pub args: Value,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct BridgeResponse {
    pub ok: bool,
    #[serde(default)]
    pub result: Value,
    #[serde(default)]
    pub error: Option<String>,
}

pub fn new_token() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

pub fn is_enabled() -> bool {
    ENABLED.load(Ordering::Relaxed)
}

pub fn port() -> u16 {
    PORT.load(Ordering::Relaxed)
}

fn token_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && !a.is_empty() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

async fn persist(file: BridgeFile) -> Result<(), String> {
    tokio::task::spawn_blocking(move || save_bridge_file(&file)).await.map_err(|e| e.to_string())?
}

static FILE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub async fn set_enabled(enabled: bool) -> Result<(), String> {
    let _guard = FILE_LOCK.lock().await;
    let mut file = tokio::task::spawn_blocking(load_bridge_file).await.map_err(|e| e.to_string())?;
    file.enabled = enabled;
    file.port = port();
    file.token = new_token();
    persist(file).await?;
    ENABLED.store(enabled, Ordering::Relaxed);
    Ok(())
}

async fn handle(app: AppHandle, stream: TcpStream) {
    let (read, mut write) = stream.into_split();
    let mut line = String::new();
    let read_ok = tokio::time::timeout(Duration::from_secs(10), BufReader::new(read.take(MAX_REQUEST_BYTES)).read_line(&mut line))
        .await
        .is_ok_and(|r| r.is_ok_and(|n| n > 0));
    let resp = if !read_ok {
        BridgeResponse { ok: false, error: Some("请求无效".into()), ..Default::default() }
    } else {
        match serde_json::from_str::<BridgeRequest>(&line) {
            Err(_) => BridgeResponse { ok: false, error: Some("请求格式错误".into()), ..Default::default() },
            Ok(req) => {
                let expected = tokio::task::spawn_blocking(load_bridge_file).await.map(|f| f.token).unwrap_or_default();
                if !is_enabled() {
                    BridgeResponse { ok: false, error: Some("澄径未开启 AI Agent 接管：请在「系统设置 → AI Agent 接入」中开启".into()), ..Default::default() }
                } else if !token_eq(&req.token, &expected) {
                    BridgeResponse { ok: false, error: Some("授权已失效：请在澄径中重新接入此 Agent".into()), ..Default::default() }
                } else {
                    match tokio::time::timeout(CALL_TIMEOUT, super::tools::call(&app, &req.tool, &req.args)).await {
                        Ok(Ok(result)) => BridgeResponse { ok: true, result, error: None },
                        Ok(Err(e)) => BridgeResponse { ok: false, error: Some(e), ..Default::default() },
                        Err(_) => BridgeResponse { ok: false, error: Some("操作超时".into()), ..Default::default() },
                    }
                }
            }
        }
    };
    if let Ok(mut body) = serde_json::to_vec(&resp) {
        body.push(b'\n');
        let _ = write.write_all(&body).await;
        let _ = write.shutdown().await;
    }
}

pub fn spawn(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let listener = match TcpListener::bind(("127.0.0.1", 0)).await {
            Ok(l) => l,
            Err(e) => {
                crate::storage::log::record("warn", &format!("ai bridge bind failed: {e}"));
                return;
            }
        };
        let Ok(addr) = listener.local_addr() else { return };
        PORT.store(addr.port(), Ordering::Relaxed);
        {
            let _guard = FILE_LOCK.lock().await;
            let mut file = tokio::task::spawn_blocking(load_bridge_file).await.unwrap_or_default();
            file.port = addr.port();
            if file.token.is_empty() {
                file.token = new_token();
            }
            ENABLED.store(file.enabled, Ordering::Relaxed);
            if let Err(e) = persist(file).await {
                crate::storage::log::record("warn", &format!("ai bridge persist failed: {e}"));
            }
        }
        let slots = std::sync::Arc::new(tokio::sync::Semaphore::new(16));
        loop {
            let (stream, peer) = match listener.accept().await {
                Ok(conn) => conn,
                Err(_) => {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    continue;
                }
            };
            if !peer.ip().is_loopback() {
                continue;
            }
            let Ok(permit) = std::sync::Arc::clone(&slots).try_acquire_owned() else {
                continue;
            };
            let app_clone = app.clone();
            tauri::async_runtime::spawn(async move {
                handle(app_clone, stream).await;
                drop(permit);
            });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_compare_is_exact_and_rejects_empty() {
        let t = new_token();
        assert_eq!(t.len(), 64);
        assert!(token_eq(&t, &t.clone()));
        assert!(!token_eq(&t, &new_token()));
        assert!(!token_eq("", ""));
        assert!(!token_eq("abc", "abcd"));
    }
}
