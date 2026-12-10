use super::super::bypass::BypassPlan;
use super::super::models::CustomConfig;
use super::yaml_str;
use std::collections::HashSet;

const FAKE_IP_FILTERS: [&str; 16] = [
    "*.lan",
    "*.local",
    "*.localdomain",
    "*.home.arpa",
    "*.arpa",
    "time.*.com",
    "ntp.*.com",
    "+.market.xiaomi.com",
    "localhost.ptlogin2.qq.com",
    "localhost.sec.qq.com",
    "*.msftncsi.com",
    "*.msftconnecttest.com",
    "+.stun.*.*",
    "+.stun.*.*.*",
    "+.push.apple.com",
    "*.mcdn.bilivideo.cn",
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
        for item in FAKE_IP_FILTERS.iter().copied().chain(cn).chain(plan.fake_ip_filter.iter().map(String::as_str)) {
            if seen.insert(item) {
                out.push_str(&format!("    - {}\n", yaml_str(item)));
            }
        }
    }
    out.push_str("  cache-algorithm: arc\n");
    out.push_str("  prefer-h3: false\n");
    let is_direct = cfg.mode == "direct";
    out.push_str(&format!("  respect-rules: {}\n", !is_direct));
    out.push_str("  default-nameserver:\n");
    out.push_str("    - 223.5.5.5\n");
    out.push_str("    - 119.29.29.29\n");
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
    fn cn_direct_keeps_mainland_domains_out_of_fake_ip() {
        let mut on = String::new();
        write_dns(&mut on, &CustomConfig::default(), &BypassPlan::default());
        assert!(on.contains("    - \"geosite:cn\"\n"), "{on}");
        let mut off = String::new();
        write_dns(&mut off, &CustomConfig { cn_direct: false, ..CustomConfig::default() }, &BypassPlan::default());
        assert!(!off.contains("\"geosite:cn\""), "{off}");
    }
}
