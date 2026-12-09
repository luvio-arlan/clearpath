//! Client side of the helper protocol: one request per connection, OS-authenticated transport.
use super::protocol::{
    read_frame, write_frame, Command, Request, Response, ERR_PROTOCOL_MISMATCH, MAX_FRAME, PROTOCOL_VERSION,
};
use std::time::Duration;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClientError {
    /// No service listening (not installed, or stopped by the OS).
    Unavailable,
    ProtocolMismatch,
    Failed(String),
}

impl std::fmt::Display for ClientError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unavailable => f.write_str("网络服务未运行"),
            Self::ProtocolMismatch => f.write_str("网络服务版本过旧，需要更新"),
            Self::Failed(e) => f.write_str(e),
        }
    }
}

/// `Start` runs `mihomo -t` (which may fetch geodata on first use) before launching.
fn timeout_for(cmd: &Command) -> Duration {
    match cmd {
        Command::Start(_) => Duration::from_secs(90),
        Command::Stop | Command::Restore | Command::Uninstall => Duration::from_secs(20),
        Command::Status | Command::Version => Duration::from_secs(3),
    }
}

fn unavailable(e: &std::io::Error) -> ClientError {
    use std::io::ErrorKind::{ConnectionRefused, NotFound, PermissionDenied};
    if matches!(e.kind(), NotFound | ConnectionRefused | PermissionDenied) {
        ClientError::Unavailable
    } else {
        ClientError::Failed(e.to_string())
    }
}

#[cfg(unix)]
async fn connect() -> Result<tokio::net::UnixStream, ClientError> {
    tokio::time::timeout(Duration::from_secs(1), tokio::net::UnixStream::connect(super::protocol::SOCKET_PATH))
        .await
        .map_err(|_| ClientError::Unavailable)?
        .map_err(|e| unavailable(&e))
}

#[cfg(windows)]
async fn connect() -> Result<tokio::net::windows::named_pipe::NamedPipeClient, ClientError> {
    const ERROR_PIPE_BUSY: i32 = 231;
    for attempt in 0..6u64 {
        match tokio::net::windows::named_pipe::ClientOptions::new().open(super::protocol::PIPE_NAME) {
            Ok(client) => return Ok(client),
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                tokio::time::sleep(Duration::from_millis(25 * (attempt + 1))).await;
            }
            Err(e) => return Err(unavailable(&e)),
        }
    }
    Err(ClientError::Failed("网络服务繁忙".into()))
}

pub fn classify(resp: Response) -> Result<Response, ClientError> {
    if resp.protocol != PROTOCOL_VERSION || resp.error.as_deref() == Some(ERR_PROTOCOL_MISMATCH) {
        return Err(ClientError::ProtocolMismatch);
    }
    Ok(resp)
}

#[cfg(any(unix, windows))]
pub async fn request(command: Command) -> Result<Response, ClientError> {
    let limit = timeout_for(&command);
    let exchange = async {
        let mut stream = connect().await?;
        let req = Request { v: PROTOCOL_VERSION, command };
        write_frame(&mut stream, &req).await.map_err(|e| ClientError::Failed(e.to_string()))?;
        let bytes = read_frame(&mut stream, MAX_FRAME).await.map_err(|e| ClientError::Failed(e.to_string()))?;
        let resp: Response = serde_json::from_slice(&bytes).map_err(|_| ClientError::ProtocolMismatch)?;
        classify(resp)
    };
    tokio::time::timeout(limit, exchange)
        .await
        .map_err(|_| ClientError::Failed("网络服务响应超时".into()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn foreign_protocol_versions_surface_as_mismatch() {
        assert!(classify(Response::ok()).is_ok());
        assert_eq!(classify(Response { protocol: PROTOCOL_VERSION + 1, ..Response::ok() }), Err(ClientError::ProtocolMismatch));
        assert_eq!(classify(Response::err(ERR_PROTOCOL_MISMATCH)), Err(ClientError::ProtocolMismatch));
        assert_eq!(timeout_for(&Command::Status), Duration::from_secs(3));
        assert_eq!(unavailable(&std::io::Error::from(std::io::ErrorKind::NotFound)), ClientError::Unavailable);
    }
}
