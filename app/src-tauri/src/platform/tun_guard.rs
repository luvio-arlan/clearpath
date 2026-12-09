//! Two TUN clients fighting over the same public routes break long-lived connections (AI agents,
//! IDE sessions) in ways that look like node failures, so takeover refuses while another one owns them.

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
        let out = tokio::time::timeout(std::time::Duration::from_secs(2), cmd.output()).await.ok()?.ok()?;
        let text = String::from_utf8_lossy(&out.stdout).into_owned();
        ifaces.push(route_interface(&text).map(str::to_string));
    }
    foreign_tunnel(&ifaces)
}

#[cfg(not(target_os = "macos"))]
pub async fn detect_foreign_tunnel() -> Option<String> {
    None
}

pub fn conflict_message(iface: &str) -> String {
    format!("检测到其他客户端的 TUN（{iface}）正在接管流量。请先关闭它的 TUN / 增强模式，再开启接管。")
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
}
