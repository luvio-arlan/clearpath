mod scoped;

use super::Snapshot;
use crate::sys::run;
use std::time::Duration;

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
    // A standalone loopback resolver can belong to a different local service.
    if contains_tun_dns(&servers) { Vec::new() } else { servers }
}

fn contains_tun_dns(servers: &[String]) -> bool {
    is_managed_dns(servers) && servers.iter().any(|s| s == TUN_DNS)
}

fn parse_services(out: &str) -> Vec<String> {
    out.lines()
        .skip(1)
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('*'))
        .map(String::from)
        .collect()
}

fn parse_dns(out: &str) -> Option<Vec<String>> {
    let out = out.trim();
    if out.starts_with("There aren't any DNS Servers set on ") {
        return Some(Vec::new());
    }
    if out.is_empty() {
        return None;
    }
    out.lines().map(str::trim).map(|s| s.parse::<std::net::IpAddr>().ok().map(|_| s.to_string())).collect()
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

async fn dns_of(service: &str) -> Option<Vec<String>> {
    let (ok, out) = run(NETWORKSETUP, &["-getdnsservers", service]).await;
    if ok { parse_dns(&out) } else { None }
}

async fn set_dns(service: &str, servers: &[String]) -> bool {
    let mut args = vec!["-setdnsservers", service];
    if servers.is_empty() {
        args.push("Empty");
    } else {
        args.extend(servers.iter().map(String::as_str));
    }
    run(NETWORKSETUP, &args).await.0
}

async fn tunnel_route(mut lookup: impl AsyncFnMut() -> Option<String>) -> Option<String> {
    // The controller may become ready before the OS installs the new TUN routes.
    let wait = async {
        for delay_ms in [0, 100, 250, 500] {
            if delay_ms != 0 {
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
            }
            if let Some(name) = lookup().await {
                if name.strip_prefix("utun").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())) {
                    return Some(name);
                }
            }
        }
        None
    };
    tokio::time::timeout(Duration::from_millis(1500), wait).await.ok().flatten()
}

async fn default_route() -> (Option<String>, Option<String>) {
    let (ok, out) = run(ROUTE, &["-n", "get", "default"]).await;
    if ok { parse_route(&out) } else { (None, None) }
}

pub async fn capture() -> Snapshot {
    let (gateway, interface) = default_route().await;
    // Read each service just before takeover. A proxy-only session never owns system DNS.
    Snapshot { dns: Vec::new(), gateway, interface }
}

fn remember_dns(
    snap: &mut Snapshot, service: &str, current: &[String], persist: impl FnOnce(&Snapshot) -> bool,
) -> bool {
    let i = snap.dns.iter().position(|(name, _)| name == service);
    if let Some(i) = i {
        if is_managed_dns(current) || snap.dns[i].1 == current {
            return true;
        }
    }
    // Preserve intervening edits and newly attached services across crashes. Do not
    // overwrite DNS until its original value has been durably recorded.
    let mut next = snap.clone();
    if let Some(i) = i {
        next.dns[i].1 = current.to_vec();
    } else {
        next.dns.push((service.to_owned(), original_dns(current.to_vec())));
    }
    if !persist(&next) {
        return false;
    }
    *snap = next;
    true
}

fn should_restore_dns(current: &[String], saved: &[String]) -> bool {
    current != saved && is_managed_dns(current)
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

    pub async fn takeover(&mut self, snapshot: &mut Option<Snapshot>) -> bool {
        let Some(snap) = snapshot.as_mut() else { return false };
        let Some(iface) = tunnel_route(async || {
            let (ok, route) = run(ROUTE, &["-n", "get", TUN_DNS]).await;
            if ok { parse_route(&route).1 } else { None }
        }).await else { return false };
        let resolver = if scoped::Relay::ensure(&mut self.relay, &iface).await {
            LOOPBACK_DNS
        } else {
            self.stop().await;
            TUN_DNS
        };
        let target = [resolver.to_string()];
        let names = services().await;
        let mut confirmed = !names.is_empty();
        for svc in names {
            let Some(current) = dns_of(&svc).await else {
                confirmed = false;
                continue;
            };
            confirmed &= remember_dns(snap, &svc, &current, super::persist)
                && (current == target || (set_dns(&svc, &target).await && dns_of(&svc).await.as_deref() == Some(&target)));
        }
        confirmed
    }
}

async fn restore_dns(
    snap: &Snapshot, actions: &mut Vec<String>,
    mut read: impl AsyncFnMut(&str) -> Option<Vec<String>>,
    mut write: impl AsyncFnMut(&str, &[String]) -> bool,
) -> Snapshot {
    let mut pending = Snapshot::default();
    for (svc, want) in &snap.dns {
        let Some(current) = read(svc).await else {
            pending.dns.push((svc.clone(), want.clone()));
            continue;
        };
        if !should_restore_dns(&current, want) {
            continue;
        }
        let ok = write(svc, want).await && read(svc).await.as_ref() == Some(want);
        if !ok {
            pending.dns.push((svc.clone(), want.clone()));
        }
        actions.push(format!("dns {svc} restored={ok}"));
    }
    pending
}

pub async fn restore(snap: Option<&Snapshot>, routes: bool) -> (Vec<String>, Snapshot) {
    let mut actions = Vec::new();
    let mut pending = Snapshot::default();
    if let Some(snap) = snap {
        pending = restore_dns(snap, &mut actions, dns_of, set_dns).await;
        if !routes {
            if !actions.is_empty() {
                flush_resolver().await;
            }
            return (actions, pending);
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
                // A failed default-route query is not proof that a new route may be replaced.
                let changed = !added && iface_now.is_some()
                    && run(ROUTE, &["-n", "change", "default", gw]).await.0;
                actions.push(format!("default route restored={}", added || changed));
            }
        }
    } else {
        for svc in services().await {
            if dns_of(&svc).await.is_some_and(|current| contains_tun_dns(&current)) {
                let ok = set_dns(&svc, &[]).await && dns_of(&svc).await.is_some_and(|v| v.is_empty());
                if !ok {
                    pending.dns.push((svc.clone(), Vec::new()));
                }
                actions.push(format!("dns {svc} cleared={ok}"));
            }
        }
    }
    let (ok, table) = run(NETSTAT, &["-rn", "-f", "inet"]).await;
    if ok {
        for (dest, iface) in parse_tun_split_routes(&table) {
            let iface_gone = !run(IFCONFIG, &[&iface]).await.0;
            if iface_gone {
                let (deleted, _) = run(ROUTE, &["-n", "delete", "-net", &dest, "-interface", &iface]).await;
                if deleted {
                    actions.push(format!("removed stale route {dest} via {iface}"));
                }
            }
        }
    }
    actions.push(format!("dns cache flushed={}", flush_resolver().await));
    (actions, pending)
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

    #[tokio::test]
    async fn restore_rechecks_changes_and_retries_only_unresolved_services() {
        let dns = ["ok", "changed", "unreadable", "failed", "stale", "same"]
            .into_iter().map(|name| (name.to_owned(), vec![])).collect();
        let snap = Snapshot { dns, interface: Some("en0".into()), ..Snapshot::default() };
        let mut writes = Vec::new();
        let mut reads = 0;
        let mut actions = Vec::new();
        let pending = restore_dns(
            &snap, &mut actions,
            async |service: &str| match service {
                "unreadable" => None,
                "changed" => Some(vec!["192.0.2.53".into()]),
                "same" => Some(vec![]),
                "ok" => {
                    reads += 1;
                    Some(if reads == 1 { vec![TUN_DNS.into()] } else { vec![] })
                }
                _ => Some(vec![LOOPBACK_DNS.into()]),
            },
            async |service: &str, want: &[String]| {
                assert!(want.is_empty());
                writes.push(service.to_owned());
                service != "failed"
            },
        ).await;
        assert_eq!(reads, 2);
        assert_eq!(writes, ["ok", "failed", "stale"]);
        assert_eq!(actions, ["dns ok restored=true", "dns failed restored=false", "dns stale restored=false"]);
        assert!(pending.interface.is_none());
        assert_eq!(pending.dns.iter().map(|s| s.0.as_str()).collect::<Vec<_>>(), ["unreadable", "failed", "stale"]);
        // Between attempts the user changed DNS on one service, the OS restored another.
        let mut fixed = false;
        let resolved = restore_dns(
            &pending, &mut actions,
            async |service: &str| match service {
                "unreadable" => Some(vec!["192.0.2.54".into()]),
                "failed" => Some(vec![]),
                "stale" => {
                    let before = std::mem::replace(&mut fixed, true);
                    Some(if before { vec![] } else { vec![TUN_DNS.into()] })
                }
                _ => panic!("unexpected retry"),
            },
            async |service: &str, _: &[String]| {
                assert_eq!(service, "stale");
                true
            },
        ).await;
        assert_eq!(resolved, Snapshot::default());
        assert_eq!(actions.last().unwrap(), "dns stale restored=true");
    }

    #[tokio::test]
    async fn takeover_waits_for_a_real_tunnel_and_never_accepts_the_default_device() {
        let mut replies = ["en0", "utun", "utun2"].into_iter();
        let iface = tunnel_route(async || replies.next().map(str::to_string)).await;
        assert_eq!(iface.as_deref(), Some("utun2"));
        assert_eq!(tunnel_route(async || Some("utun1b".to_string())).await, None);
    }

    #[test]
    fn takeover_needs_a_saved_snapshot_and_respects_later_dns_edits() {
        let mut snap = Snapshot::default();
        let saved = vec!["192.0.2.10".to_string()];
        let edited = vec!["192.0.2.11".to_string()];
        let managed = vec![LOOPBACK_DNS.to_string()];
        assert!(!remember_dns(&mut snap, "Wi-Fi", &saved, |_| false));
        assert!(snap.dns.is_empty());
        assert!(remember_dns(&mut snap, "Wi-Fi", &saved, |_| true));
        assert!(remember_dns(&mut snap, "Wi-Fi", &managed, |_| panic!("unchanged")));
        assert_eq!(snap.dns[0].1, saved);
        assert!(!should_restore_dns(&edited, &saved));
        assert!(!should_restore_dns(&[], &saved));
        assert!(should_restore_dns(&managed, &saved));
        assert!(!remember_dns(&mut snap, "Wi-Fi", &edited, |_| false));
        assert_eq!(snap.dns[0].1, saved);
        assert!(remember_dns(&mut snap, "Wi-Fi", &edited, |_| true));
        assert_eq!(snap.dns, [("Wi-Fi".to_string(), edited)]);
    }

    #[test]
    fn parses_networksetup_and_route_output() {
        let services = "An asterisk (*) denotes that a network service is disabled.\nWi-Fi\n*Bluetooth PAN\nThunderbolt Bridge\n";
        assert_eq!(parse_services(services), ["Wi-Fi", "Thunderbolt Bridge"]);
        assert_eq!(parse_dns("There aren't any DNS Servers set on Wi-Fi.\n"), Some(Vec::new()));
        assert_eq!(parse_dns("10.0.0.53\nfe80::1\n").unwrap(), ["10.0.0.53", "fe80::1"]);
        for unknown in ["", "networksetup timed out", "192.0.2.1\ninvalid line"] {
            assert_eq!(parse_dns(unknown), None);
        }
        assert!(original_dns(vec![TUN_DNS.into()]).is_empty());
        assert_eq!(original_dns(vec![LOOPBACK_DNS.into()]), [LOOPBACK_DNS]);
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
