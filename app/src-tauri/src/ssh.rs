use crate::models::NodeConfig;
use crate::{storage, validate};
use std::path::PathBuf;
use std::process::{Output, Stdio};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::Command;

pub enum SshMode {
    Multiplexed { persist_secs: u32 },
    Dedicated,
}

pub fn control_path() -> Option<PathBuf> {
    control_path_for(&storage::config_dir())
}

fn control_path_for(dir: &std::path::Path) -> Option<PathBuf> {
    let preferred = dir.join("s-%C");
    (preferred.to_string_lossy().len() + 38 <= 98).then_some(preferred)
}

pub fn expand_key_path(raw: &str) -> String {
    let trimmed = raw.trim();
    let relative = trimmed
        .strip_prefix("~/")
        .map(std::borrow::Cow::Borrowed)
        .or_else(|| {
            trimmed
                .strip_prefix(r"~\")
                .map(|rest| std::borrow::Cow::Owned(rest.replace('\\', "/")))
        });
    relative
        .and_then(|rest| {
            dirs::home_dir().map(|home| home.join(rest.as_ref()).to_string_lossy().into_owned())
        })
        .unwrap_or_else(|| trimmed.into())
}

pub fn command(
    node: &NodeConfig,
    mode: SshMode,
    extra_args: &[String],
    remote_cmd: &str,
) -> Result<Command, String> {
    let args = build_ssh_args(node, mode, extra_args, remote_cmd, cfg!(windows))?;
    let mut cmd = crate::platform::process::silent_command("ssh");
    cmd.kill_on_drop(true);
    cmd.args(args);
    Ok(cmd)
}

async fn read_capped<R: AsyncRead + Unpin>(
    reader: Option<R>,
    max_bytes: usize,
) -> Result<Vec<u8>, &'static str> {
    let Some(mut r) = reader else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        let n = r.read(&mut chunk).await.map_err(|_| "SSH 读取输出失败")?;
        if n == 0 {
            return Ok(out);
        }
        if out.len().saturating_add(n) > max_bytes {
            return Err("SSH 输出超出上限");
        }
        out.extend_from_slice(&chunk[..n]);
    }
}

pub async fn run_output_bounded(
    mut cmd: Command,
    timeout: Duration,
    max_bytes: usize,
) -> Result<Output, String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd.spawn().map_err(spawn_error)?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let result = tokio::time::timeout(timeout, async {
        let (out, err, status) = tokio::try_join!(
            read_capped(stdout, max_bytes),
            read_capped(stderr, max_bytes),
            async { child.wait().await.map_err(|_| "等待 SSH 进程失败") }
        )?;
        Ok::<Output, &'static str>(Output {
            status,
            stdout: out,
            stderr: err,
        })
    })
    .await;
    match result {
        Ok(Ok(output)) => Ok(output),
        Ok(Err(msg)) => {
            let _ = child.kill().await;
            let _ = child.wait().await;
            Err(msg.into())
        }
        Err(_) => {
            let _ = child.kill().await;
            let _ = child.wait().await;
            Err("SSH 执行超时".into())
        }
    }
}

pub fn spawn_error(e: std::io::Error) -> String {
    if cfg!(windows) && e.kind() == std::io::ErrorKind::NotFound {
        "未找到 ssh，请在 Windows 设置 → 可选功能中启用 OpenSSH 客户端".into()
    } else {
        format!("SSH 启动失败: {e}")
    }
}

pub fn format_failure(exit_code: Option<i32>, stderr: &str, context: &str) -> String {
    let trimmed = stderr.trim();
    if !trimmed.is_empty() {
        let lower = trimmed.to_ascii_lowercase();
        if lower.contains("permission denied")
            || lower.contains("publickey")
            || lower.contains("authentication failed")
            || lower.contains("too many authentication failures")
        {
            return format!("SSH 免密认证失败，无法{context}");
        }
        if lower.contains("host key verification failed") {
            return format!("SSH 主机指纹校验失败，无法{context}");
        }
        if lower.contains("could not resolve")
            || lower.contains("name or service not known")
            || lower.contains("nodename nor servname")
            || lower.contains("temporary failure in name resolution")
        {
            return format!("DNS 解析失败或网络离线，无法{context}");
        }
        if lower.contains("timed out") || lower.contains("timeout") {
            return format!("SSH 连接超时，无法{context}");
        }
        if lower.contains("kex_exchange_identification")
            || lower.contains("banner exchange")
            || lower.contains("handshake")
            || lower.contains("protocol version")
            || lower.contains("connection closed by")
        {
            return format!("SSH 握手失败，无法{context}");
        }
        if lower.contains("network is unreachable")
            || lower.contains("no route to host")
            || lower.contains("host is down")
            || lower.contains("connection refused")
            || lower.contains("connection reset")
            || lower.contains("broken pipe")
            || lower.contains("closed by remote host")
        {
            return format!("SSH 目标不可达或连接中断，无法{context}");
        }
        let first_line = trimmed.lines().next().unwrap_or(trimmed);
        return first_line.chars().take(180).collect();
    }
    match exit_code {
        Some(124) => format!("SSH 连接超时（退出码 124），无法{context}"),
        Some(255) => format!("SSH 目标不可达或握手中断（退出码 255），无法{context}"),
        Some(code @ (137 | 143)) => format!("SSH 进程异常中止（退出码 {code}），无法{context}"),
        Some(code) => format!("SSH 远端执行失败（退出码 {code}），无法{context}"),
        None => format!("SSH 进程异常中止，无法{context}"),
    }
}

pub fn build_ssh_args(
    node: &NodeConfig,
    mode: SshMode,
    extra_args: &[String],
    remote_cmd: &str,
    is_windows: bool,
) -> Result<Vec<String>, String> {
    build_ssh_args_at(
        node,
        mode,
        extra_args,
        remote_cmd,
        is_windows,
        control_path(),
    )
}

fn build_ssh_args_at(
    node: &NodeConfig,
    mode: SshMode,
    extra_args: &[String],
    remote_cmd: &str,
    is_windows: bool,
    control: Option<PathBuf>,
) -> Result<Vec<String>, String> {
    let host = validate::host(&node.host)?;
    let user = validate::ssh_user(&node.ssh_user)?;
    if node.ssh_port == 0 {
        return Err("SSH 端口无效".into());
    }
    let mut args = Vec::new();
    let mut option = |value: String| args.extend(["-o".into(), value]);
    for value in [
        "BatchMode=yes",
        "ConnectTimeout=6",
        "StrictHostKeyChecking=accept-new",
        "LogLevel=ERROR",
    ] {
        option(value.into());
    }
    match mode {
        SshMode::Multiplexed { persist_secs } => {
            option("ServerAliveInterval=5".into());
            if !is_windows {
                if let Some(path) = control {
                    option("ControlMaster=auto".into());
                    option(format!("ControlPersist={persist_secs}s"));
                    option(format!("ControlPath={}", path.display()));
                }
            }
        }
        SshMode::Dedicated => {
            if !is_windows {
                option("ControlMaster=no".into());
                option("ControlPath=none".into());
            }
            for value in [
                "ServerAliveInterval=10",
                "ServerAliveCountMax=2",
                "ExitOnForwardFailure=yes",
            ] {
                option(value.into());
            }
        }
    }
    args.extend(["-p".into(), node.ssh_port.to_string()]);
    if let Some(key) = node
        .ssh_key_path
        .as_deref()
        .filter(|key| !key.trim().is_empty())
    {
        args.extend(["-i".into(), expand_key_path(key)]);
    }
    args.extend_from_slice(extra_args);
    args.extend(["--".into(), format!("{user}@{host}"), remote_cmd.into()]);
    Ok(args)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(user: &str, host: &str) -> NodeConfig {
        NodeConfig {
            id: "n1".into(),
            name: "n".into(),
            flag: "🌐".into(),
            city: "LA".into(),
            isp_tag: "Dual ISP".into(),
            host: host.into(),
            vless_port: 443,
            panel_url: String::new(),
            panel_username: None,
            sub_url: None,
            mihomo_sub_url: None,
            ssh_port: 2222,
            ssh_user: user.into(),
            ssh_key_path: Some("~/.ssh/id_test".into()),
            reality_target: None,
            monthly_total_gb: 1000.0,
            reset_day: 1,
            created_at: String::new(),
            source: "test".into(),
        }
    }

    #[test]
    fn command_terminates_options_before_destination() {
        let cmd = command(&node("root", "1.2.3.4"), SshMode::Dedicated, &[], "true").unwrap();
        let args: Vec<String> = cmd
            .as_std()
            .get_args()
            .map(|a| a.to_string_lossy().to_string())
            .collect();
        let sep = args.iter().position(|a| a == "--").expect("-- separator");
        assert_eq!(args[sep + 1], "root@1.2.3.4");
        assert_eq!(args[sep + 2], "true");
        assert!(args.contains(&"2222".to_string()));
    }

    #[test]
    fn platform_options_and_home_paths() {
        let node = node("root", "1.2.3.4");
        let short = PathBuf::from("/h/.config/clearpath/s-%C");
        for windows in [false, true] {
            for mode in [
                SshMode::Dedicated,
                SshMode::Multiplexed { persist_secs: 30 },
            ] {
                let args =
                    build_ssh_args_at(&node, mode, &[], "true", windows, Some(short.clone()))
                        .unwrap();
                assert_eq!(args.iter().any(|s| s.starts_with("Control")), !windows);
            }
        }
        let unshared = build_ssh_args_at(
            &node,
            SshMode::Multiplexed { persist_secs: 30 },
            &[],
            "true",
            false,
            None,
        )
        .unwrap();
        assert!(!unshared.iter().any(|s| s.starts_with("ControlPath")));
        assert!(control_path_for(std::path::Path::new("/h/.config/clearpath")).is_some());
        assert!(control_path_for(&PathBuf::from("/".repeat(60))).is_none());
        assert_eq!(
            expand_key_path(r"~\.ssh\id_ed25519"),
            expand_key_path("~/.ssh/id_ed25519")
        );
    }

    #[test]
    fn command_rejects_injected_user_or_host() {
        assert!(command(
            &node("-oProxyCommand=id", "1.2.3.4"),
            SshMode::Dedicated,
            &[],
            "x"
        )
        .is_err());
        assert!(command(
            &node("root", "-oProxyCommand=id"),
            SshMode::Dedicated,
            &[],
            "x"
        )
        .is_err());
        let mut bad_port = node("root", "1.2.3.4");
        bad_port.ssh_port = 0;
        assert!(command(&bad_port, SshMode::Dedicated, &[], "x").is_err());
    }

    #[test]
    fn overly_long_config_dir_disables_control_path_instead_of_shared_tmp() {
        let long = PathBuf::from(format!("/{}", "a".repeat(80)));
        assert!(control_path_for(&long).is_none());
        assert!(control_path_for(std::path::Path::new("/tmp/short")).is_some());
    }

    #[test]
    fn format_failure_distinguishes_timeout_handshake_unreachable_and_auth() {
        let disconnect = format_failure(Some(255), "", "采样三网质量");
        assert!(!disconnect.contains("认证"));
        assert!(disconnect.contains("不可达") && disconnect.contains("255"));

        let exit_timeout = format_failure(Some(124), "", "采样三网质量");
        assert!(exit_timeout.contains("超时"));

        let timeout = format_failure(Some(255), "ssh: connect to host 1.2.3.4 port 22: Operation timed out", "采样三网质量");
        assert!(timeout.contains("连接超时"));

        let handshake = format_failure(Some(255), "kex_exchange_identification: read: Connection reset by peer", "采样三网质量");
        assert!(handshake.contains("握手失败"));

        let remote_err = format_failure(Some(1), "", "采样三网质量");
        assert!(remote_err.contains("退出码 1"));

        let auth = format_failure(Some(255), "root@1.2.3.4: Permission denied (publickey).", "采样三网质量");
        assert!(auth.contains("免密认证失败"));

        let offline = format_failure(Some(255), "ssh: connect to host 1.2.3.4 port 22: Network is unreachable", "采样三网质量");
        assert!(offline.contains("不可达"));
    }
}
