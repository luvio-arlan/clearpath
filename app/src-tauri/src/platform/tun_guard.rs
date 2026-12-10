use std::time::Duration;

#[cfg(target_os = "macos")]
pub const PROBE_TARGETS: [&str; 2] = ["1.1.1.1", "8.8.8.8"];

#[cfg(any(target_os = "macos", test))]
pub fn route_interface(output: &str) -> Option<&str> {
    output.lines().find_map(|l| l.trim().strip_prefix("interface:").map(str::trim))
}

#[cfg(any(target_os = "macos", test))]
pub fn foreign_tunnel(ifaces: &[Option<String>]) -> Option<String> {
    let first = ifaces.first()?.as_deref()?;
    let tunnel = first.starts_with("utun");
    (tunnel && ifaces.iter().all(|i| i.as_deref() == Some(first))).then(|| first.to_string())
}

#[cfg(target_os = "macos")]
async fn probe_route_iface(dst: &str) -> Option<String> {
    let mut cmd = super::process::silent_command("/sbin/route");
    cmd.args(["-n", "get", dst]).kill_on_drop(true);
    let out = tokio::time::timeout(Duration::from_secs(2), cmd.output()).await.ok()?.ok()?;
    route_interface(&String::from_utf8_lossy(&out.stdout)).map(str::to_string)
}

#[cfg(target_os = "macos")]
pub async fn detect_foreign_tunnel() -> Option<String> {
    let (a, b) = tokio::join!(
        probe_route_iface(PROBE_TARGETS[0]),
        probe_route_iface(PROBE_TARGETS[1]),
    );
    foreign_tunnel(&[a, b])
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
    format!("请先关闭其他代理软件（它的虚拟网卡 {iface} 正在接管流量）")
}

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
        Some(proc_name) => format!("请先关闭其他代理软件（端口 {port} 正被「{proc_name}」占用）"),
        None => format!("请先关闭其他代理软件（端口 {port} 正被占用）"),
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
        for msg in [port_conflict_message(7897, None), conflict_message("utun1024")] {
            assert!(msg.starts_with("请先关闭其他代理软件"));
            assert!(!msg.contains("订阅"), "端口冲突不应触发「去导入」");
        }
    }

    #[tokio::test]
    async fn detects_bound_loopback_port_and_allows_free_port() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(detect_port_conflict(port).await.is_some());
        drop(listener);
        // 并行测试可能立刻复用刚释放的临时端口，换新端口重试几次避免偶发失败
        let mut freed = false;
        for _ in 0..5 {
            let probe = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let free_port = probe.local_addr().unwrap().port();
            drop(probe);
            if detect_port_conflict(free_port).await.is_none() {
                freed = true;
                break;
            }
        }
        assert!(freed, "a released loopback port must read as free");
    }
}
