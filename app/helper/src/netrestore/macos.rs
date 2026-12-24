mod scoped;

use super::Snapshot;
use crate::sys::run;

const NETWORKSETUP: &str = "/usr/sbin/networksetup";
const ROUTE: &str = "/sbin/route";
const IFCONFIG: &str = "/sbin/ifconfig";
const NETSTAT: &str = "/usr/sbin/netstat";
const TUN_SPLIT_NETS: [&str; 3] = ["0/1", "128.0/1", "198.18/15"];
pub const TUN_DNS: &str = "198.18.0.2";
const LOOPBACK_DNS: &str = "::1";

fn is_managed_dns(servers: &[String]) -> bool {
    !servers.is_empty() && servers.iter().all(|s| s == TUN_DNS || s == LOOPBACK_DNS)
}

fn original_dns(servers: Vec<String>) -> Vec<String> {
    if is_managed_dns(&servers) { Vec::new() } else { servers }
}

fn parse_services(out: &str) -> Vec<String> {
    out.lines()
        .skip(1)
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('*'))
        .map(String::from)
        .collect()
}

fn parse_dns(out: &str) -> Vec<String> {
    if out.contains("aren't any DNS Servers") {
        return Vec::new();
    }
    out.lines()
        .map(str::trim)
        .filter(|l| l.parse::<std::net::IpAddr>().is_ok())
        .map(String::from)
        .collect()
}

fn parse_route(out: &str) -> (Option<String>, Option<String>) {
    let field = |name: &str| {
        out.lines()
            .find_map(|l| l.trim().strip_prefix(name))
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    };
    (field("gateway:"), field("interface:"))
}

fn parse_tun_split_routes(out: &str) -> Vec<(String, String)> {
    let mut found = Vec::new();
    for line in out.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 4 {
            continue;
        }
        let dest = cols[0];
        let iface = cols[3];
        if TUN_SPLIT_NETS.contains(&dest) && iface.starts_with("utun") {
            found.push((dest.to_string(), iface.to_string()));
        }
    }
    found
}

pub async fn foreign_tun_active() -> bool {
    let mut first: Option<String> = None;
    for target in ["1.1.1.1", "8.8.8.8"] {
        let (ok, out) = run(ROUTE, &["-n", "get", target]).await;
        if !ok {
            return false;
        }
        let (_, iface) = parse_route(&out);
        match iface {
            Some(i) if i.starts_with("utun") => {
                if let Some(ref prev) = first {
                    if prev != &i {
                        return false;
                    }
                } else {
                    first = Some(i);
                }
            }
            _ => return false,
        }
    }
    first.is_some()
}

async fn services() -> Vec<String> {
    let (ok, out) = run(NETWORKSETUP, &["-listallnetworkservices"]).await;
    if ok { parse_services(&out) } else { Vec::new() }
}

async fn dns_of(service: &str) -> Vec<String> {
    parse_dns(&run(NETWORKSETUP, &["-getdnsservers", service]).await.1)
}

async fn default_route() -> (Option<String>, Option<String>) {
    let (ok, out) = run(ROUTE, &["-n", "get", "default"]).await;
    if ok { parse_route(&out) } else { (None, None) }
}

pub async fn capture() -> Snapshot {
    let mut dns = Vec::new();
    for svc in services().await {
        let servers = original_dns(dns_of(&svc).await);
        dns.push((svc, servers));
    }
    let (gateway, interface) = default_route().await;
    Snapshot { dns, gateway, interface }
}

#[derive(Default)]
pub struct DnsGuard {
    relay: Option<scoped::Relay>,
}

impl DnsGuard {
    pub async fn stop(&mut self) {
        if let Some(mut relay) = self.relay.take() {
            relay.stop().await;
        }
    }

    pub async fn takeover(&mut self, snapshot: &mut Option<Snapshot>) {
        let (ok, route) = run(ROUTE, &["-n", "get", TUN_DNS]).await;
        let iface = parse_route(&route).1.unwrap_or_default();
        let resolver = if ok && scoped::Relay::ensure(&mut self.relay, &iface).await {
            LOOPBACK_DNS
        } else {
            self.stop().await;
            TUN_DNS
        };
        for svc in services().await {
            let current = dns_of(&svc).await;
            if current != [resolver] {
                if let Some(snap) = snapshot.as_mut() {
                    if !snap.dns.iter().any(|(name, _)| name == &svc) {
                        snap.dns.push((svc.clone(), original_dns(current)));
                        super::persist(snap);
                    }
                }
                run(NETWORKSETUP, &["-setdnsservers", &svc, resolver]).await;
            }
        }
    }
}

pub async fn restore(snap: Option<&Snapshot>) -> Vec<String> {
    let mut actions = Vec::new();
    if let Some(snap) = snap {
        for (svc, want) in &snap.dns {
            if &dns_of(svc).await == want {
                continue;
            }
            let mut args = vec!["-setdnsservers", svc.as_str()];
            if want.is_empty() {
                args.push("Empty");
            } else {
                args.extend(want.iter().map(String::as_str));
            }
            let (ok, _) = run(NETWORKSETUP, &args).await;
            actions.push(format!("dns {svc} restored={ok}"));
        }
        let (_, iface_now) = default_route().await;
        let stale = match iface_now.as_deref() {
            None => true,
            Some(i) if i.starts_with("utun") => !run(IFCONFIG, &[i]).await.0,
            Some(_) => false,
        };
        if let (true, Some(gw), Some(iface)) = (stale, snap.gateway.as_deref(), snap.interface.as_deref()) {
            if !iface.starts_with("utun") {
                let (added, _) = run(ROUTE, &["-n", "add", "default", gw]).await;
                if !added {
                    run(ROUTE, &["-n", "change", "default", gw]).await;
                }
                actions.push(format!("default route -> {gw}"));
            }
        }
    } else {
        for svc in services().await {
            if is_managed_dns(&dns_of(&svc).await) {
                let (ok, _) = run(NETWORKSETUP, &["-setdnsservers", &svc, "Empty"]).await;
                actions.push(format!("dns {svc} cleared={ok}"));
            }
        }
    }
    let (ok, table) = run(NETSTAT, &["-rn", "-f", "inet"]).await;
    if ok {
        for (dest, iface) in parse_tun_split_routes(&table) {
            let iface_gone = !run(IFCONFIG, &[&iface]).await.0;
            if iface_gone || dest == "198.18/15" {
                let (deleted, _) = run(ROUTE, &["-n", "delete", "-net", &dest, "-interface", &iface]).await;
                if deleted {
                    actions.push(format!("removed stale route {dest} via {iface}"));
                }
            }
        }
    }
    flush_resolver().await;
    actions.push("dns cache flushed".into());
    actions
}

pub async fn flush_resolver() -> bool {
    let ((a, _), (b, _)) = tokio::join!(
        run("/usr/bin/dscacheutil", &["-flushcache"]),
        run("/usr/bin/killall", &["-HUP", "mDNSResponder"]),
    );
    a && b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_networksetup_and_route_output() {
        let services = "An asterisk (*) denotes that a network service is disabled.\nWi-Fi\n*Bluetooth PAN\nThunderbolt Bridge\n";
        assert_eq!(parse_services(services), ["Wi-Fi", "Thunderbolt Bridge"]);
        assert!(parse_dns("There aren't any DNS Servers set on Wi-Fi.\n").is_empty());
        assert_eq!(parse_dns("10.0.0.53\nfe80::1\n"), ["10.0.0.53", "fe80::1"]);
        assert!(original_dns(vec![TUN_DNS.into()]).is_empty());
        assert!(original_dns(vec![LOOPBACK_DNS.into()]).is_empty());
        assert!(original_dns(vec![LOOPBACK_DNS.into(), TUN_DNS.into()]).is_empty());
        assert_eq!(original_dns(vec![TUN_DNS.into(), "1.1.1.1".into()]), [TUN_DNS, "1.1.1.1"]);
        assert_eq!(original_dns(vec!["192.168.1.1".into()]), ["192.168.1.1"]);
        let route = "   route to: default\ndestination: default\n    gateway: 192.168.1.1\n  interface: en0\n";
        assert_eq!(parse_route(route), (Some("192.168.1.1".into()), Some("en0".into())));
        assert_eq!(parse_route("route: writing to routing socket: not in table"), (None, None));
        let netstat = "Destination        Gateway            Flags               Netif Expire\n0/1                198.18.0.1         UGScg             utun9\n128.0/1            198.18.0.1         UGSc              utun9\n198.18/15          utun9              USc               utun9\ndefault            192.168.1.1        UGScg               en0\n";
        assert_eq!(
            parse_tun_split_routes(netstat),
            vec![
                ("0/1".into(), "utun9".into()),
                ("128.0/1".into(), "utun9".into()),
                ("198.18/15".into(), "utun9".into()),
            ]
        );
    }
}
