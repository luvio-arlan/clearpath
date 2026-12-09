use super::Snapshot;
use crate::sys::run;

const NETWORKSETUP: &str = "/usr/sbin/networksetup";
const ROUTE: &str = "/sbin/route";
const IFCONFIG: &str = "/sbin/ifconfig";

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
        let servers = dns_of(&svc).await;
        dns.push((svc, servers));
    }
    let (gateway, interface) = default_route().await;
    Snapshot { dns, gateway, interface }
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
    }
    flush_resolver().await;
    actions.push("dns cache flushed".into());
    actions
}

pub async fn flush_resolver() -> bool {
    let (a, _) = run("/usr/bin/dscacheutil", &["-flushcache"]).await;
    let (b, _) = run("/usr/bin/killall", &["-HUP", "mDNSResponder"]).await;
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
        let route = "   route to: default\ndestination: default\n    gateway: 192.168.1.1\n  interface: en0\n";
        assert_eq!(parse_route(route), (Some("192.168.1.1".into()), Some("en0".into())));
        assert_eq!(parse_route("route: writing to routing socket: not in table"), (None, None));
    }
}
