use crate::models::NodeConfig;
use crate::{storage, validate};
use std::path::PathBuf;
use tokio::process::Command;

/// How the ssh client shares connections with other invocations.
pub enum SshMode {
    /// One-shot command multiplexed over the shared ControlMaster (carrier probe, kernel audit).
    Multiplexed { persist_secs: u32 },
    /// Dedicated long-lived session that never touches the shared master (panel API tunnel).
    Dedicated,
}

/// ControlMaster socket path. macOS caps Unix socket paths at 104 bytes and `%C` expands to
/// 40 hex chars, so fall back to `/tmp` for very long home directories.
pub fn control_path() -> PathBuf {
    let preferred = storage::config_dir().join("s-%C");
    if preferred.to_string_lossy().len() + 38 <= 98 {
        preferred
    } else {
        PathBuf::from("/tmp/nisp-%C")
    }
}

/// Expands a leading `~/` to the current user's home directory.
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

/// Builds `ssh [hardened opts] [extra_args] -- user@host remote_cmd` for `node`.
pub fn command(
    node: &NodeConfig,
    mode: SshMode,
    extra_args: &[String],
    remote_cmd: &str,
) -> Result<Command, String> {
    let args = build_ssh_args(node, mode, extra_args, remote_cmd, cfg!(windows))?;
    let mut cmd = crate::platform::process::silent_command("ssh");
    cmd.args(args);
    Ok(cmd)
}

pub fn spawn_error(e: std::io::Error) -> String {
    if cfg!(windows) && e.kind() == std::io::ErrorKind::NotFound {
        "未找到 ssh，请在 Windows 设置 → 可选功能中启用 OpenSSH 客户端".into()
    } else {
        format!("SSH 启动失败: {e}")
    }
}

pub fn build_ssh_args(
    node: &NodeConfig,
    mode: SshMode,
    extra_args: &[String],
    remote_cmd: &str,
    is_windows: bool,
) -> Result<Vec<String>, String> {
    let host = validate::host(&node.host)?;
    let user = validate::ssh_user(&node.ssh_user)?;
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
                option("ControlMaster=auto".into());
                option(format!("ControlPersist={persist_secs}s"));
                option(format!("ControlPath={}", control_path().display()));
            }
        }
        SshMode::Dedicated => {
            if !is_windows {
                option("ControlMaster=no".into());
                option("ControlPath=none".into());
            }
            for value in [
                "ServerAliveInterval=15",
                "ServerAliveCountMax=3",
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
        for windows in [false, true] {
            for mode in [
                SshMode::Dedicated,
                SshMode::Multiplexed { persist_secs: 30 },
            ] {
                let args = build_ssh_args(&node, mode, &[], "true", windows).unwrap();
                assert_eq!(args.iter().any(|s| s.starts_with("Control")), !windows);
            }
        }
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
    }
}
