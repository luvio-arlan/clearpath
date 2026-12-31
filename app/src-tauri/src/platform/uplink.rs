#[cfg(any(target_os = "macos", windows))]
use std::collections::HashMap;
#[cfg(any(target_os = "macos", windows))]
use std::net::{IpAddr, SocketAddr};
#[cfg(any(target_os = "macos", windows))]
use std::num::NonZeroU32;
#[cfg(any(target_os = "macos", windows))]
use std::sync::Mutex;
#[cfg(any(target_os = "macos", windows))]
use std::time::{Duration, Instant};

pub fn lan_changed(last: &mut Option<String>, current: Option<String>) -> bool {
    let Some(address) = current else { return false };
    let changed = last.as_ref().is_some_and(|old| old != &address);
    *last = Some(address);
    changed
}

#[cfg(any(windows, test))]
pub fn is_proxy_tun_adapter(name: &str, desc: &str) -> bool {
    name.trim().eq_ignore_ascii_case("meta")
        || [name, desc].iter().any(|text| {
            let s = text.to_lowercase();
            ["mihomo", "clash", "wintun"]
                .iter()
                .any(|word| s.contains(word))
        })
}

#[cfg(any(windows, test))]
pub fn is_virtual_tunnel_adapter(name: &str, desc: &str) -> bool {
    [name, desc].iter().any(|text| {
        let s = text.to_lowercase();
        [
            "wintun",
            "mihomo",
            "clash",
            "tailscale",
            "hyper-v",
            "vethernet",
            "virtualbox host-only",
            "vmware network adapter vmnet",
            "loopback",
            "wireguard",
            "openvpn",
            "zerotier",
            "tunnel",
            "utun",
            "tap-windows",
            "tun adapter",
            "teredo",
            "isatap",
        ]
        .iter()
        .any(|word| s.contains(word))
            || s.split(|c: char| !c.is_alphanumeric())
                .any(|w| matches!(w, "tap" | "tun" | "meta"))
    })
}

#[cfg(windows)]
fn bind_interface(socket: &socket2::Socket, index: NonZeroU32) -> Option<()> {
    use std::os::windows::io::AsRawSocket;
    use windows_sys::Win32::Networking::WinSock::{setsockopt, IPPROTO_IP, IP_UNICAST_IF};
    let network_index = index.get().to_be();
    (unsafe {
        setsockopt(
            socket.as_raw_socket() as usize,
            IPPROTO_IP,
            IP_UNICAST_IF,
            (&network_index as *const u32).cast(),
            4,
        )
    } == 0)
        .then_some(())
}

#[cfg(windows)]
async fn uplink_index() -> Option<NonZeroU32> {
    if let Some((at, idx)) = UPLINK.lock().ok().and_then(|g| *g) {
        if at.elapsed() < UPLINK_TTL {
            return idx;
        }
    }
    let idx = network()
        .await
        .ok()
        .and_then(|n| n.route)
        .and_then(|(i, _)| NonZeroU32::new(i));
    if let Ok(mut guard) = UPLINK.lock() {
        *guard = Some((Instant::now(), idx));
    }
    idx
}

#[cfg(windows)]
pub use native::network;
#[cfg(windows)]
mod native {
    use super::{is_proxy_tun_adapter, is_virtual_tunnel_adapter};
    use std::{
        io,
        net::Ipv4Addr,
        ptr::{null, null_mut},
    };
    use windows_sys::Win32::{
        Foundation::ERROR_BUFFER_OVERFLOW,
        NetworkManagement::{IpHelper::*, Ndis::IfOperStatusUp},
        Networking::WinSock::{AF_INET, SOCKADDR_IN},
    };

    pub struct Adapter {
        pub index: u32,
        pub alias: String,
        pub metric: u32,
        pub wifi: bool,
    }
    #[derive(Default)]
    pub struct Network {
        pub adapters: Vec<Adapter>,
        pub route: Option<(u32, Ipv4Addr)>,
        pub tun_active: bool,
    }

    unsafe fn wide(ptr: *const u16) -> String {
        if ptr.is_null() {
            return String::new();
        }
        let mut len = 0;
        while *ptr.add(len) != 0 {
            len += 1;
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len))
    }
    fn adapters() -> io::Result<Network> {
        let mut size = 15 * 1024;
        for _ in 0..4 {
            if size > 16 * 1024 * 1024 {
                return Err(io::Error::other("adapter table too large"));
            }
            let mut buf = vec![0u64; (size as usize).div_ceil(8)];
            let mut ptr = buf.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
            let status = unsafe {
                GetAdaptersAddresses(
                    u32::from(AF_INET),
                    GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER,
                    null(),
                    ptr,
                    &mut size,
                )
            };
            if status == ERROR_BUFFER_OVERFLOW {
                continue;
            }
            if status != 0 {
                return Err(io::Error::from_raw_os_error(status as i32));
            }
            let mut net = Network::default();
            unsafe {
                while let Some(a) = ptr.as_ref() {
                    ptr = a.Next;
                    if a.OperStatus != IfOperStatusUp {
                        continue;
                    }
                    let alias = wide(a.FriendlyName);
                    let desc = wide(a.Description);
                    let mut addr = a.FirstUnicastAddress;
                    let mut benchmark = false;
                    while let Some(ip) = addr.as_ref() {
                        addr = ip.Next;
                        if let Some(s) = ip.Address.lpSockaddr.as_ref() {
                            if s.sa_family == AF_INET {
                                let bytes = (*ip.Address.lpSockaddr.cast::<SOCKADDR_IN>())
                                    .sin_addr
                                    .S_un
                                    .S_addr
                                    .to_ne_bytes();
                                benchmark |= bytes[0] == 198 && matches!(bytes[1], 18 | 19);
                            }
                        }
                    }
                    net.tun_active |= benchmark || is_proxy_tun_adapter(&alias, &desc);
                    if benchmark
                        || matches!(a.IfType, IF_TYPE_SOFTWARE_LOOPBACK | IF_TYPE_TUNNEL)
                        || is_virtual_tunnel_adapter(&alias, &desc)
                    {
                        continue;
                    }
                    net.adapters.push(Adapter {
                        index: a.Anonymous1.Anonymous.IfIndex,
                        alias,
                        metric: a.Ipv4Metric,
                        wifi: a.IfType == IF_TYPE_IEEE80211,
                    });
                }
            }
            return Ok(net);
        }
        Err(io::Error::other("adapter table changed during query"))
    }
    struct Routes(*mut MIB_IPFORWARD_TABLE2);
    impl Drop for Routes {
        fn drop(&mut self) {
            unsafe {
                FreeMibTable(self.0.cast());
            }
        }
    }
    fn snapshot() -> io::Result<Network> {
        let mut net = adapters()?;
        unsafe {
            let mut p = null_mut();
            let status = GetIpForwardTable2(AF_INET, &mut p);
            if status != 0 {
                return Err(io::Error::from_raw_os_error(status as i32));
            }
            if p.is_null() {
                return Ok(net);
            }
            let table = Routes(p);
            let routes = std::slice::from_raw_parts(
                std::ptr::addr_of!((*table.0).Table).cast::<MIB_IPFORWARD_ROW2>(),
                (*table.0).NumEntries as usize,
            );
            net.route = routes
                .iter()
                .filter(|r| {
                    r.DestinationPrefix.PrefixLength == 0
                        && r.DestinationPrefix.Prefix.Ipv4.sin_addr.S_un.S_addr == 0
                })
                .filter_map(|r| {
                    let a = net.adapters.iter().find(|a| a.index == r.InterfaceIndex)?;
                    Some((
                        u64::from(a.metric) + u64::from(r.Metric),
                        a.index,
                        Ipv4Addr::from(r.NextHop.Ipv4.sin_addr.S_un.S_addr.to_ne_bytes()),
                    ))
                })
                .min()
                .map(|(_, idx, ip)| (idx, ip));
        }
        Ok(net)
    }
    pub async fn network() -> Result<Network, String> {
        tokio::task::spawn_blocking(snapshot)
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())
    }
}

#[cfg(any(target_os = "macos", windows))]
const UPLINK_TTL: Duration = Duration::from_secs(30);
#[cfg(target_os = "macos")]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum UplinkRoute {
    Physical(NonZeroU32),
    Tunnel,
    Missing,
}

#[cfg(target_os = "macos")]
static UPLINK: Mutex<Option<(Instant, UplinkRoute)>> = Mutex::new(None);
#[cfg(windows)]
static UPLINK: Mutex<Option<(Instant, Option<NonZeroU32>)>> = Mutex::new(None);
#[cfg(any(target_os = "macos", windows))]
static GOOD_PORT: Mutex<Option<HashMap<String, u16>>> = Mutex::new(None);
#[cfg(any(target_os = "macos", windows))]
static LAST_RTT: Mutex<Option<HashMap<String, f64>>> = Mutex::new(None);

#[cfg(target_os = "macos")]
pub(crate) fn interface_index(name: &str) -> Option<NonZeroU32> {
    let name = std::ffi::CString::new(name).ok()?;
    // SAFETY: name owns the NUL-terminated string for the duration of this call.
    NonZeroU32::new(unsafe { libc::if_nametoindex(name.as_ptr()) })
}

#[cfg(target_os = "macos")]
async fn uplink_route() -> UplinkRoute {
    if let Some((at, route)) = UPLINK.lock().ok().and_then(|g| *g) {
        if at.elapsed() < UPLINK_TTL {
            return route;
        }
    }
    let mut cmd = super::process::silent_command("/sbin/route");
    cmd.args(["-n", "get", "default"]).kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(2), cmd.output())
        .await
        .ok()
        .and_then(Result::ok);
    let route = match output {
        None => UplinkRoute::Tunnel,
        Some(o) => {
            let iface = String::from_utf8(o.stdout).ok().and_then(|text| {
                text.lines().find_map(|l| {
                    l.trim()
                        .strip_prefix("interface:")
                        .map(|v| v.trim().to_string())
                })
            });
            match iface {
                None => UplinkRoute::Missing,
                Some(name) if name.starts_with("utun") || name.starts_with("lo") => UplinkRoute::Tunnel,
                Some(name) => interface_index(&name)
                    .map_or(UplinkRoute::Missing, UplinkRoute::Physical),
            }
        }
    };
    if let Ok(mut guard) = UPLINK.lock() {
        *guard = Some((Instant::now(), route));
    }
    route
}

#[cfg(target_os = "macos")]
async fn uplink_index() -> Option<NonZeroU32> {
    match uplink_route().await {
        UplinkRoute::Physical(idx) => Some(idx),
        UplinkRoute::Tunnel | UplinkRoute::Missing => None,
    }
}

#[cfg(any(target_os = "macos", windows))]
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum UplinkProbe {
    Reachable(f64),
    AllPortsFailed,
    NoPhysicalUplink,
}

#[cfg(any(target_os = "macos", windows))]
pub(crate) async fn tcping_bound(ip: IpAddr, port: u16, index: NonZeroU32, timeout: Duration) -> Option<f64> {
    let IpAddr::V4(v4) = ip else {
        return None;
    };
    let socket = socket2::Socket::new(
        socket2::Domain::IPV4,
        socket2::Type::STREAM,
        Some(socket2::Protocol::TCP),
    )
    .ok()?;
    #[cfg(target_os = "macos")]
    socket.bind_device_by_index_v4(Some(index)).ok()?;
    #[cfg(windows)]
    bind_interface(&socket, index)?;
    socket.set_nonblocking(true).ok()?;
    let tcp = tokio::net::TcpSocket::from_std_stream(socket.into());
    let start = Instant::now();
    let connected =
        tokio::time::timeout(timeout, tcp.connect(SocketAddr::new(IpAddr::V4(v4), port))).await;
    matches!(connected, Ok(Ok(_)))
        .then(|| (start.elapsed().as_secs_f64() * 1000.0 * 10.0).round() / 10.0)
}

#[cfg(any(target_os = "macos", windows))]
pub fn reset_cache() {
    if let Ok(mut g) = UPLINK.lock() {
        *g = None;
    }
    if let Ok(mut g) = GOOD_PORT.lock() {
        *g = None;
    }
    if let Ok(mut g) = LAST_RTT.lock() {
        *g = None;
    }
}

#[cfg(any(target_os = "macos", windows))]
pub fn forget_host(host: &str) {
    if let Ok(mut cache) = GOOD_PORT.lock() {
        if let Some(ports) = cache.as_mut() {
            ports.remove(host);
        }
    }
    if let Ok(mut cache) = LAST_RTT.lock() {
        if let Some(rtts) = cache.as_mut() {
            rtts.remove(host);
        }
    }
}

#[cfg(any(target_os = "macos", windows, test))]
fn should_reprobe_spike(ms: f64, baseline: Option<f64>) -> bool {
    match baseline {
        None => ms > 280.0,
        Some(base) => ms > base * 1.35 && (ms - base) >= 50.0,
    }
}

#[cfg(any(target_os = "macos", windows, test))]
fn update_rtt_baseline(prev: Option<f64>, measured: f64) -> f64 {
    match prev {
        None => measured,
        Some(base) if measured < base => base * 0.55 + measured * 0.45,
        Some(base) => base * 0.85 + measured * 0.15,
    }
}

#[cfg(any(target_os = "macos", windows))]
pub async fn probe_candidates(host: &str, ip: IpAddr, ports: &[u16]) -> UplinkProbe {
    if !ip.is_ipv4() || ports.is_empty() {
        return UplinkProbe::NoPhysicalUplink;
    }
    let Some(index) = uplink_index().await else {
        return UplinkProbe::NoPhysicalUplink;
    };
    let remembered = GOOD_PORT
        .lock()
        .ok()
        .and_then(|g| g.as_ref().and_then(|m| m.get(host).copied()))
        .filter(|p| ports.contains(p));
    let baseline = LAST_RTT
        .lock()
        .ok()
        .and_then(|g| g.as_ref().and_then(|m| m.get(host).copied()));
    let ordered = remembered
        .into_iter()
        .chain(ports.iter().copied().filter(|p| Some(*p) != remembered));
    for port in ordered {
        if let Some(first_ms) = crate::probe_burst::first_ok(|| tcping_bound(ip, port, index, Duration::from_secs(3))).await {
            let measured = if should_reprobe_spike(first_ms, baseline) {
                match tcping_bound(ip, port, index, Duration::from_secs(2)).await {
                    Some(warm_ms) => first_ms.min(warm_ms),
                    None => first_ms,
                }
            } else {
                first_ms
            };
            if let Ok(mut guard) = GOOD_PORT.lock() {
                guard
                    .get_or_insert_with(HashMap::new)
                    .insert(host.to_string(), port);
            }
            if let Ok(mut guard) = LAST_RTT.lock() {
                guard
                    .get_or_insert_with(HashMap::new)
                    .insert(host.to_string(), update_rtt_baseline(baseline, measured));
            }
            return UplinkProbe::Reachable(measured);
        }
    }
    UplinkProbe::AllPortsFailed
}

#[cfg(any(target_os = "macos", windows))]
pub async fn local_uplink_reachable() -> Option<bool> {
    #[cfg(target_os = "macos")]
    let index = match uplink_route().await {
        UplinkRoute::Physical(idx) => idx,
        UplinkRoute::Missing => return Some(false),
        UplinkRoute::Tunnel => return None,
    };
    #[cfg(windows)]
    let index = match uplink_index().await {
        Some(idx) => idx,
        None => {
            return network()
                .await
                .ok()
                .and_then(|n| (!n.tun_active && n.route.is_none()).then_some(false));
        }
    };
    let timeout = Duration::from_millis(1500);
    let (a, b) = tokio::join!(
        tcping_bound(IpAddr::V4(std::net::Ipv4Addr::new(223, 5, 5, 5)), 53, index, timeout),
        tcping_bound(IpAddr::V4(std::net::Ipv4Addr::new(119, 29, 29, 29)), 53, index, timeout)
    );
    Some(a.is_some() || b.is_some())
}

#[cfg(not(any(target_os = "macos", windows)))]
pub async fn local_uplink_reachable() -> Option<bool> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lan_transition_survives_an_empty_sample_without_repeated_resets() {
        let mut last = None;
        for (value, changed) in [(Some("a"), false), (None, false), (Some("b"), true), (Some("b"), false)] {
            assert_eq!(lan_changed(&mut last, value.map(str::to_owned)), changed);
        }
    }

    #[test]
    fn excludes_virtual_not_physical() {
        for name in [
            "Wintun",
            "Clash",
            "vEthernet (Default Switch)",
            "TAP-Windows Adapter",
            "tailscale",
        ] {
            assert!(is_virtual_tunnel_adapter("Ethernet", name));
        }
        assert!(!is_virtual_tunnel_adapter("WLAN", "Intel Wi-Fi 6E"));
        assert!(!is_virtual_tunnel_adapter(
            "Ethernet",
            "Parallels Virtual Network"
        ));
        assert!(!is_virtual_tunnel_adapter(
            "Ethernet",
            "Red Hat VirtIO Ethernet Adapter"
        ));
        assert!(is_proxy_tun_adapter("Meta", "Wintun Userspace Tunnel"));
        assert!(is_proxy_tun_adapter("Clash Meta", "Network Adapter"));
        assert!(!is_proxy_tun_adapter("Ethernet", "Meta Quest Virtual Adapter"));
        assert!(!is_proxy_tun_adapter("WLAN", "Metal USB NIC"));
    }

    #[test]
    fn spike_reprobe_catches_cold_or_radio_wakeup_spikes_only() {
        assert!(should_reprobe_spike(390.0, None));
        assert!(!should_reprobe_spike(210.0, None));
        assert!(should_reprobe_spike(420.0, Some(200.0)));
        assert!(!should_reprobe_spike(235.0, Some(200.0)));
        assert!(!should_reprobe_spike(55.0, Some(30.0)));
        assert!(update_rtt_baseline(Some(200.0), 420.0) < 240.0);
        assert!(update_rtt_baseline(Some(300.0), 200.0) < 260.0);
    }
}
