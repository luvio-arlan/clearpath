//! Pre-flight conflict guards: prevents two TUN clients from fighting over public routes AND
//! prevents split-brain when another proxy client (e.g. Clash Verge with TUN off) still holds
//! Clearpath's mixed-port (like 127.0.0.1:7897).

use std::time::Duration;

/// Public addresses that any full-tunnel client routes; checking several avoids a single exclusion.
#[cfg(target_os = "macos")]
pub const PROBE_TARGETS: [&str; 2] = ["1.1.1.1", "8.8.8.8"];

/// `interface:` line of `route -n get <dst>` output.
#[cfg(any(target_os = "macos", test))]
pub fn route_interface(output: &str) -> Option<&str> {
    output.lines().find_map(|l| l.trim().strip_prefix("interface:").map(str::trim))
}

/// A tunnel only counts as foreign when every probe goes through it.
#[cfg(any(target_os = "macos", test))]
pub fn foreign_tunnel(ifaces: &[Option<String>]) -> Option<String> {
    let first = ifaces.first()?.as_deref()?;
    let tunnel = first.starts_with("utun");
    (tunnel && ifaces.iter().all(|i| i.as_deref() == Some(first))).then(|| first.to_string())
}

#[cfg(target_os = "macos")]
pub async fn detect_foreign_tunnel() -> Option<String> {
    let mut ifaces = Vec::with_capacity(PROBE_TARGETS.len());
    for dst in PROBE_TARGETS {
        let mut cmd = super::process::silent_command("/sbin/route");
        cmd.args(["-n", "get", dst]).kill_on_drop(true);
        let out = tokio::time::timeout(Duration::from_secs(2), cmd.output()).await.ok()?.ok()?;
        let text = String::from_utf8_lossy(&out.stdout).into_owned();
        ifaces.push(route_interface(&text).map(str::to_string));
    }
    foreign_tunnel(&ifaces)
}

#[cfg(windows)]
pub async fn detect_foreign_tunnel() -> Option<String> {
    let net = super::uplink::network().await.ok()?;
    net.tun_active.then(|| "Wintun/VPN".to_string())
}

#[cfg(not(any(target_os = "macos", windows)))]
pub async fn detect_foreign_tunnel() -> Option<String> {
    None
}

pub fn conflict_message(iface: &str) -> String {
    format!("检测到其他客户端的 TUN（{iface}）正在接管流量。请先关闭它的 TUN / 增强模式，再开启接管。")
}

/// Parses `lsof -F cn` output (`c<command>`).
#[cfg(any(target_os = "macos", test))]
pub fn parse_lsof_command(output: &str) -> Option<String> {
    output
        .lines()
        .find_map(|l| l.strip_prefix('c'))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

#[cfg(target_os = "macos")]
async fn listener_name(port: u16) -> Option<String> {
    let mut cmd = super::process::silent_command("/usr/sbin/lsof");
    cmd.args(["-nP", &format!("-iTCP:{port}"), "-sTCP:LISTEN", "-F", "c"])
        .kill_on_drop(true);
    let out = tokio::time::timeout(Duration::from_secs(1), cmd.output()).await.ok()?.ok()?;
    parse_lsof_command(&String::from_utf8_lossy(&out.stdout))
}

#[cfg(not(target_os = "macos"))]
async fn listener_name(_port: u16) -> Option<String> {
    None
}

/// Detects whether another process already listens on `127.0.0.1:<port>`.
/// Call only when Clearpath's own managed core is NOT currently running!
pub async fn detect_port_conflict(port: u16) -> Option<String> {
    if port == 0 {
        return None;
    }
    let addr = format!("127.0.0.1:{port}");
    let occupied = tokio::time::timeout(
        Duration::from_millis(250),
        tokio::net::TcpStream::connect(&addr),
    )
    .await
    .is_ok_and(|res| res.is_ok());
    if !occupied {
        return None;
    }
    let owner = listener_name(port).await;
    Some(port_conflict_message(port, owner.as_deref()))
}

pub fn port_conflict_message(port: u16, owner: Option<&str>) -> String {
    match owner {
        Some(proc_name) => format!(
            "本地混合端口 127.0.0.1:{port} 已被「{proc_name}」占用。请先完全退出其他代理客户端（或在「订阅配置」更换混合端口），避免端口与 TUN 流量脑裂。"
        ),
        None => format!(
            "本地混合端口 127.0.0.1:{port} 已被其他进程占用（常见原因：Clash Verge 等客户端仅关闭了 TUN 但主程序仍在运行）。请先完全退出该客户端或在「订阅配置」更换混合端口。"
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_tunnel_owning_every_probe_is_foreign() {
        let out = "   route to: 1.1.1.1\n  interface: utun1024\n      flags: <UP,DONE>\n";
        assert_eq!(route_interface(out), Some("utun1024"));
        assert_eq!(route_interface("route: writing to routing socket: not in table"), None);
        let some = |s: &str| Some(s.to_string());
        assert_eq!(foreign_tunnel(&[some("utun1024"), some("utun1024")]), Some("utun1024".into()));
        assert_eq!(foreign_tunnel(&[some("en0"), some("en0")]), None);
        assert_eq!(foreign_tunnel(&[some("utun4"), some("en0")]), None);
        assert_eq!(foreign_tunnel(&[None, None]), None);
        assert!(conflict_message("utun1024").contains("utun1024"));
    }

    #[test]
    fn parses_lsof_command_and_formats_port_conflict() {
        assert_eq!(parse_lsof_command("p79414\ncverge-mihomo\n").as_deref(), Some("verge-mihomo"));
        assert_eq!(parse_lsof_command("p123\n"), None);
        assert!(port_conflict_message(7897, Some("verge-mihomo")).contains("verge-mihomo"));
        assert!(port_conflict_message(7897, None).contains("7897"));
    }

    #[tokio::test]
    async fn detects_bound_loopback_port_and_allows_free_port() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(detect_port_conflict(port).await.is_some());
        drop(listener);
        assert!(detect_port_conflict(port).await.is_none());
    }
}
