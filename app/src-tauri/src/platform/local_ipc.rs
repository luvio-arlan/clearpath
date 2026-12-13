//! 本机代理内核的控制通道：macOS / Linux 为 Unix 域套接字，Windows 为命名管道。

use std::time::Duration;

#[cfg(unix)]
pub type LocalEndpoint = std::path::PathBuf;
#[cfg(windows)]
pub type LocalEndpoint = String;

#[cfg(unix)]
pub const SOURCE: &str = "unix-socket";
#[cfg(windows)]
pub const SOURCE: &str = "named-pipe";

#[cfg(target_os = "macos")]
async fn current_uid() -> Option<u32> {
    Some(unsafe { libc::getuid() })
}

#[cfg(all(unix, not(target_os = "macos")))]
async fn current_uid() -> Option<u32> {
    use std::os::unix::fs::MetadataExt;
    let home = dirs::home_dir()?;
    tokio::fs::metadata(home).await.ok().map(|m| m.uid())
}

#[cfg(unix)]
pub async fn candidates(is_core_name: fn(&str) -> bool) -> Vec<LocalEndpoint> {
    use std::path::PathBuf;
    let mut paths = Vec::new();
    if let Some(uid) = current_uid().await {
        paths.push(PathBuf::from(format!("/var/run/clash-verge-service/users/{uid}/verge-mihomo.sock")));
    }
    paths.push(PathBuf::from("/tmp/verge/verge-mihomo.sock"));
    for dir in [PathBuf::from("/tmp"), std::env::temp_dir()] {
        let Ok(mut rd) = tokio::fs::read_dir(&dir).await else {
            continue;
        };
        while let Ok(Some(entry)) = rd.next_entry().await {
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            if name.ends_with(".sock") && is_core_name(&name) && !paths.contains(&path) {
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
pub async fn candidates(is_core_name: fn(&str) -> bool) -> Vec<LocalEndpoint> {
    let mut pipes: Vec<String> = [r"\\.\pipe\verge-mihomo", r"\\.\pipe\Sparkle\mihomo"].map(String::from).to_vec();
    if let Ok(mut rd) = tokio::fs::read_dir(r"\\.\pipe\").await {
        while let Ok(Some(entry)) = rd.next_entry().await {
            let name = entry.file_name().to_string_lossy().into_owned();
            let leaf = name.rsplit('\\').next().unwrap_or(&name);
            if is_core_name(leaf) || name.to_ascii_lowercase().starts_with("mihomoparty") {
                let full = format!(r"\\.\pipe\{name}");
                if !pipes.contains(&full) {
                    pipes.push(full);
                }
            }
        }
    }
    pipes
}

#[cfg(unix)]
pub async fn connect(path: &LocalEndpoint, timeout: Duration) -> Result<tokio::net::UnixStream, String> {
    tokio::time::timeout(timeout, tokio::net::UnixStream::connect(path))
        .await
        .map_err(|_| "连接本地代理内核超时".to_string())?
        .map_err(|_| "无法连接本地代理内核".to_string())
}

/// 管道忙（ERROR_PIPE_BUSY）时按 25 ms 递增退避，最多 6 次；连接本身不阻塞，所以不用外层超时。
#[cfg(windows)]
pub async fn connect(name: &LocalEndpoint, _timeout: Duration) -> Result<tokio::net::windows::named_pipe::NamedPipeClient, String> {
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
    Err("代理内核通信管道繁忙，请稍后重试".into())
}
