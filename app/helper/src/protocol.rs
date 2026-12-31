use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

pub const PROTOCOL_VERSION: u32 = 1;
pub const MAX_FRAME: usize = 64 * 1024;
pub const MAX_START_FRAME: usize = 2 * 1024 * 1024;

#[cfg(unix)]
pub const SOCKET_PATH: &str = "/var/run/clearpath/helper.sock";
#[cfg(windows)]
pub const PIPE_NAME: &str = r"\\.\pipe\clearpath-helper";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StartArgs {
    pub config: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "cmd", content = "args", rename_all = "camelCase")]
#[allow(dead_code)] // 供 app/src-tauri 与 helper 双端共享，Restore 变体为保留恢复协议
pub enum Command {
    Start(StartArgs),
    Stop,
    Status,
    Restore,
    Version,
    Uninstall,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Request {
    pub v: u32,
    pub command: Command,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum CorePhase {
    #[default]
    Stopped,
    Starting,
    Running,
    Recovering,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CoreStatus {
    pub phase: CorePhase,
    pub pid: Option<u32>,
    pub controller: Option<String>,
    pub secret: Option<String>,
    pub restarts: u32,
    pub last_error: Option<String>,
    pub tun: bool,
    pub dns_pending: bool,
    pub fake_ip_enabled: Option<bool>,
    pub started_at_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct VersionInfo {
    pub protocol: u32,
    pub helper: String,
    pub core_sha256: String,
    pub build: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Response {
    pub protocol: u32,
    pub ok: bool,
    pub error: Option<String>,
    pub status: Option<CoreStatus>,
    pub version: Option<VersionInfo>,
}

#[allow(dead_code)] // helper 服务端构造响应；app 端仅反序列化
impl Response {
    pub fn ok() -> Self {
        Self { protocol: PROTOCOL_VERSION, ok: true, ..Self::default() }
    }
    pub fn err(message: impl Into<String>) -> Self {
        Self { protocol: PROTOCOL_VERSION, error: Some(message.into()), ..Self::default() }
    }
}

pub const ERR_PROTOCOL_MISMATCH: &str = "PROTOCOL_MISMATCH";

#[allow(dead_code)] // helper 服务端解码请求；app 端仅编码发送
pub fn decode_request(bytes: &[u8]) -> Result<Request, String> {
    if bytes.len() > MAX_START_FRAME {
        return Err("frame too large".into());
    }
    let probe: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| "malformed frame")?;
    if probe.get("v").and_then(serde_json::Value::as_u64) != Some(u64::from(PROTOCOL_VERSION)) {
        return Err(ERR_PROTOCOL_MISMATCH.into());
    }
    let req: Request = serde_json::from_value(probe).map_err(|_| "unknown command")?;
    if bytes.len() > MAX_FRAME && !matches!(req.command, Command::Start(_)) {
        return Err("frame too large".into());
    }
    Ok(req)
}

pub async fn write_frame<W: AsyncWrite + Unpin, T: Serialize>(w: &mut W, value: &T) -> std::io::Result<()> {
    let body = serde_json::to_vec(value).map_err(std::io::Error::other)?;
    // JSON escaping also counts towards the receiver's budget. Do not send a header
    // for a request the helper would drop before reading the body.
    if body.len() > MAX_START_FRAME {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "启动配置编码后超过 2 MiB，请拆分订阅或精简附加规则后重试",
        ));
    }
    let len = u32::try_from(body.len()).map_err(std::io::Error::other)?;
    w.write_all(&len.to_be_bytes()).await?;
    w.write_all(&body).await?;
    w.flush().await
}

pub async fn read_frame<R: AsyncRead + Unpin>(r: &mut R, max: usize) -> std::io::Result<Vec<u8>> {
    let mut len = [0u8; 4];
    r.read_exact(&mut len).await?;
    let len = u32::from_be_bytes(len) as usize;
    if len > max {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "frame too large"));
    }
    let mut buf = vec![0u8; len];
    r.read_exact(&mut buf).await?;
    Ok(buf)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(v: u32, cmd: &str) -> Vec<u8> {
        format!(r#"{{"v":{v},"command":{{"cmd":"{cmd}"}}}}"#).into_bytes()
    }

    #[test]
    fn decodes_allowlisted_commands_and_rejects_everything_else() {
        assert_eq!(decode_request(&frame(PROTOCOL_VERSION, "status")).map(|r| r.command), Ok(Command::Status));
        assert_eq!(decode_request(&frame(PROTOCOL_VERSION, "exec")), Err("unknown command".into()));
        assert_eq!(decode_request(&frame(PROTOCOL_VERSION + 1, "status")), Err(ERR_PROTOCOL_MISMATCH.into()));
        assert_eq!(decode_request(b"not json"), Err("malformed frame".into()));

        let big = "x".repeat(MAX_FRAME);
        let start = serde_json::to_vec(&Request {
            v: PROTOCOL_VERSION,
            command: Command::Start(StartArgs { config: big.clone() }),
        })
        .unwrap();
        assert!(decode_request(&start).is_ok());
        let padded = format!(r#"{{"v":{PROTOCOL_VERSION},"command":{{"cmd":"stop"}},"pad":"{big}"}}"#);
        assert_eq!(decode_request(padded.as_bytes()), Err("frame too large".into()));
    }

    #[tokio::test]
    async fn frames_round_trip_and_enforce_length_cap() {
        let (mut a, mut b) = tokio::io::duplex(1024);
        write_frame(&mut a, &Response::ok()).await.unwrap();
        let bytes = read_frame(&mut b, MAX_FRAME).await.unwrap();
        let resp: Response = serde_json::from_slice(&bytes).unwrap();
        assert!(resp.ok && resp.protocol == PROTOCOL_VERSION);

        a.write_all(&(u32::MAX).to_be_bytes()).await.unwrap();
        assert!(read_frame(&mut b, MAX_FRAME).await.is_err());
    }

    #[tokio::test]
    async fn overlarge_start_command_is_rejected_before_any_bytes_are_sent() {
        let config = "\n".repeat(MAX_START_FRAME / 2);
        let req = Request { v: PROTOCOL_VERSION, command: Command::Start(StartArgs { config }) };
        let mut wire = Vec::new();
        let err = write_frame(&mut wire, &req).await.expect_err("escaped payload exceeded the frame budget");
        assert!(wire.is_empty());
        assert!(err.to_string().contains("2 MiB"));

        let mut req = Request { v: PROTOCOL_VERSION, command: Command::Start(StartArgs { config: String::new() }) };
        let overhead = serde_json::to_vec(&req).unwrap().len();
        req.command = Command::Start(StartArgs { config: "a".repeat(MAX_START_FRAME - overhead) });
        write_frame(&mut wire, &req).await.unwrap();
        assert_eq!(wire.len(), MAX_START_FRAME + 4);
        assert_eq!(decode_request(&wire[4..]).unwrap(), req);
    }
}
