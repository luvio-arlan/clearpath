use super::super::bypass::BypassPlan;
use super::super::models::CustomConfig;
use super::yaml_str;
use std::collections::HashSet;

const FAKE_IP_FILTERS: [&str; 33] = [
    "*.lan",
    "*.local",
    "*.localdomain",
    "*.home.arpa",
    "*.arpa",
    "geosite:private",
    "time.*.com",
    "time.*.gov",
    "time.*.apple.com",
    "ntp.*.com",
    "ntp.*.org",
    "+.pool.ntp.org",
    "+.market.xiaomi.com",
    "localhost.ptlogin2.qq.com",
    "localhost.sec.qq.com",
    "*.msftncsi.com",
    "www.msftncsi.com",
    "dns.msftncsi.com",
    "*.msftconnecttest.com",
    "www.msftconnecttest.com",
    "captive.apple.com",
    "stun.*.*",
    "stun.*.*.*",
    "+.stun.*.*",
    "+.stun.*.*.*",
    "+.stun.*.*.*.*",
    "+.push.apple.com",
    "*.mcdn.bilivideo.cn",
    "+.tailscale.com",
    "controlplane.tailscale.com",
    "+.ts.net",
    "router.asus.com",
    "tplogin.cn",
];

const BOOTSTRAP_DNS: [&str; 4] =
    ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query", "223.5.5.5", "119.29.29.29"];

const DOH_BOOTSTRAP_HOSTS: [(&str, [&str; 2]); 4] = [
    ("cloudflare-dns.com", ["1.1.1.1", "1.0.0.1"]),
    ("dns.google", ["8.8.8.8", "8.8.4.4"]),
    ("dns.alidns.com", ["223.5.5.5", "223.6.6.6"]),
    ("doh.pub", ["1.12.12.12", "120.53.53.53"]),
];

pub fn valid_dns_entry(entry: &str) -> bool {
    let s = entry.trim();
    if s.is_empty() || s.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return false;
    }
    if let Some((scheme, rest)) = s.split_once("://") {
        matches!(
            scheme.to_ascii_lowercase().as_str(),
            "https" | "tls" | "quic" | "udp" | "tcp" | "dhcp" | "rcode"
        ) && !rest.is_empty()
    } else {
        s.eq_ignore_ascii_case("system")
            || s.parse::<std::net::IpAddr>().is_ok()
            || s.parse::<std::net::SocketAddr>().is_ok()
    }
}

fn push_list(out: &mut String, indent: &str, items: &[String]) {
    for item in items {
        out.push_str(&format!("{indent}- {}\n", yaml_str(item)));
    }
}

pub(super) fn write_dns(out: &mut String, cfg: &CustomConfig, plan: &BypassPlan) {
    if !cfg.dns_enable {
        return;
    }
    out.push_str("\ndns:\n");
    out.push_str("  enable: true\n");
    out.push_str(&format!("  ipv6: {}\n", cfg.ipv6));
    out.push_str("  listen: 127.0.0.1:1053\n");
    out.push_str(&format!("  enhanced-mode: {}\n", cfg.dns_enhanced_mode));
    if cfg.dns_enhanced_mode == "fake-ip" {
        out.push_str("  fake-ip-range: 198.18.0.1/16\n");
        out.push_str("  fake-ip-filter-mode: blacklist\n");
        out.push_str("  fake-ip-filter:\n");
        let mut seen = HashSet::new();
        // 国内域名拿真实 IP：缓存 IP 的 App（微信等）切换线路或关代理后不会残留假地址
        let cn = cfg.cn_direct.then_some("geosite:cn");
        for item in FAKE_IP_FILTERS
            .iter()
            .copied()
            .chain(cn)
            .chain(cfg.fake_ip_filter.iter().map(String::as_str))
            .chain(plan.fake_ip_filter.iter().map(String::as_str))
        {
            if seen.insert(item) {
                out.push_str(&format!("    - {}\n", yaml_str(item)));
            }
        }
    }
    out.push_str("  cache-algorithm: arc\n");
    out.push_str("  prefer-h3: false\n");
    out.push_str("  use-hosts: true\n");
    out.push_str("  use-system-hosts: false\n");
    let is_direct = cfg.mode == "direct";
    out.push_str(&format!("  respect-rules: {}\n", !is_direct));
    // 引导解析器用 IP 直连 DoH（443）兜底：企业 / 校园网常封锁所有公共 DNS 的 53 端口。
    out.push_str("  default-nameserver:\n");
    for server in BOOTSTRAP_DNS {
        out.push_str(&format!("    - {server}\n"));
    }
    out.push_str("  proxy-server-nameserver:\n");
    push_list(out, "    ", &cfg.direct_dns);
    out.push_str("  direct-nameserver:\n");
    push_list(out, "    ", &cfg.direct_dns);
    out.push_str("  direct-nameserver-follow-policy: true\n");
    out.push_str("  nameserver:\n");
    push_list(out, "    ", if is_direct { &cfg.direct_dns } else { &cfg.proxy_dns });
    out.push_str("  nameserver-policy:\n");
    for (domain, servers) in &plan.policy {
        out.push_str(&format!("    {}:\n", yaml_str(domain)));
        push_list(out, "      ", servers);
    }
    out.push_str("    'geosite:cn,private':\n");
    push_list(out, "      ", &cfg.direct_dns);
    out.push_str("  fallback: []\n");
    out.push_str("\nhosts:\n");
    for (host, ips) in DOH_BOOTSTRAP_HOSTS {
        out.push_str(&format!("  {}: [{}, {}]\n", yaml_str(host), ips[0], ips[1]));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_known_dns_schemes_and_system_resolver() {
        for ok in ["system", "10.0.0.53", "10.0.0.53:5353", "dhcp://en0", "https://dns.example/dns-query"] {
            assert!(valid_dns_entry(ok), "{ok}");
        }
        for bad in ["", "ftp://x", "https://", "a b", "dns.example"] {
            assert!(!valid_dns_entry(bad), "{bad}");
        }
    }

    #[test]
    fn cn_direct_keeps_mainland_domains_out_of_fake_ip_and_preseeds_doh_hosts() {
        let mut on = String::new();
        write_dns(&mut on, &CustomConfig::default(), &BypassPlan::default());
        assert!(on.contains("    - \"geosite:cn\"\n"), "{on}");
        assert!(on.contains("  use-hosts: true\n  use-system-hosts: false\n"), "{on}");
        assert!(on.contains("  \"cloudflare-dns.com\": [1.1.1.1, 1.0.0.1]\n"), "{on}");
        assert!(on.contains("  \"dns.google\": [8.8.8.8, 8.8.4.4]\n"), "{on}");
        let mut off = String::new();
        write_dns(&mut off, &CustomConfig { cn_direct: false, ..CustomConfig::default() }, &BypassPlan::default());
        assert!(!off.contains("\"geosite:cn\""), "{off}");
    }

    #[test]
    fn bootstrap_and_mainland_dns_survive_networks_that_block_port_53() {
        let mut out = String::new();
        write_dns(&mut out, &CustomConfig::default(), &BypassPlan::default());
        let section = |key: &str| -> Vec<String> {
            out.split(&format!("  {key}:\n")).nth(1).unwrap_or("").lines().take_while(|l| l.starts_with("    -")).map(|l| l.trim_start_matches("    - ").trim_matches('"').to_string()).collect()
        };
        let ip_doh = |s: &String| s.strip_prefix("https://").and_then(|r| r.split('/').next()).is_some_and(|h| h.parse::<std::net::IpAddr>().is_ok());
        assert!(section("default-nameserver").iter().any(ip_doh), "{out}");
        assert!(section("direct-nameserver").iter().all(ip_doh), "国内 DoH 不得依赖 53 端口引导：{out}");
    }

    #[test]
    fn merges_user_fake_ip_whitelist_and_deduplicates() {
        let mut out = String::new();
        let cfg = CustomConfig {
            fake_ip_filter: vec!["*.corp.internal".into(), "+.dev.company.com".into(), "*.lan".into()],
            ..CustomConfig::default()
        };
        write_dns(&mut out, &cfg, &BypassPlan::default());
        assert!(out.contains("    - \"*.corp.internal\"\n"), "{out}");
        assert!(out.contains("    - \"+.dev.company.com\"\n"), "{out}");
        assert_eq!(out.matches("\"*.lan\"").count(), 1, "{out}");
    }
}
