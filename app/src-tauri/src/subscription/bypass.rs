use super::compose::valid_dns_entry;
use super::models::{BypassEntry, CustomConfig, MAX_BYPASS_ENTRIES, MAX_FAKE_IP_FILTERS};
use std::collections::HashSet;
use std::net::IpAddr;

const MAX_ENTRY_DNS: usize = 4;
const MAX_NOTE_CHARS: usize = 40;

pub const LAN_CIDRS: [&str; 7] = [
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "169.254.0.0/16",
    "100.64.0.0/10",
    "fc00::/7",
    "fe80::/10",
];
const LAN_SUFFIXES: [&str; 4] = ["local", "lan", "localdomain", "home.arpa"];
const CAPTIVE_DOMAINS: [&str; 7] = [
    "captive.apple.com",
    "connectivitycheck.gstatic.com",
    "connectivitycheck.android.com",
    "detectportal.firefox.com",
    "nmcheck.gnome.org",
    "www.msftconnecttest.com",
    "www.msftncsi.com",
];

#[derive(Debug, Default, PartialEq, Eq)]
pub struct BypassPlan {
    pub fake_ip_filter: Vec<String>,
    pub policy: Vec<(String, Vec<String>)>,
    pub rules: Vec<String>,
    pub route_exclude: Vec<String>,
}

fn valid_host_label(label: &str) -> bool {
    !label.is_empty()
        && label.len() <= 63
        && !label.starts_with('-')
        && !label.ends_with('-')
        && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn canonical_domain(raw: &str) -> Option<String> {
    let s = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    (s.len() <= 253 && s.split('.').all(valid_host_label)).then_some(s)
}

pub fn canonical_cidr(raw: &str) -> Option<String> {
    let (ip_raw, len_raw) = raw.trim().split_once('/')?;
    let ip: IpAddr = ip_raw.parse().ok()?;
    let len: u32 = len_raw.parse().ok()?;
    match ip {
        IpAddr::V4(v4) if len <= 32 => {
            let mask = if len == 0 { 0 } else { u32::MAX << (32 - len) };
            Some(format!("{}/{len}", std::net::Ipv4Addr::from(u32::from(v4) & mask)))
        }
        IpAddr::V6(v6) if len <= 128 => {
            let mask = if len == 0 { 0 } else { u128::MAX << (128 - len) };
            Some(format!("{}/{len}", std::net::Ipv6Addr::from(u128::from(v6) & mask)))
        }
        _ => None,
    }
}

pub fn canonical_cidr_or_ip(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_start_matches('[').trim_end_matches(']');
    if trimmed.contains('/') {
        return canonical_cidr(trimmed);
    }
    match trimmed.parse::<IpAddr>().ok()? {
        IpAddr::V4(v4) => Some(format!("{v4}/32")),
        IpAddr::V6(v6) => Some(format!("{v6}/128")),
    }
}

pub fn canonical_fake_ip_filter(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 253 || s.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    if let Some((rule_type, rest)) = s.split_once(',') {
        let payload = rest.split(',').next()?.trim();
        return match rule_type.trim().to_ascii_uppercase().as_str() {
            "DOMAIN" => canonical_domain(payload),
            "DOMAIN-SUFFIX" => canonical_domain(payload.trim_start_matches('.')).map(|d| format!("+.{d}")),
            _ => None,
        };
    }
    let lower = s.to_ascii_lowercase();
    if let Some(tag) = lower.strip_prefix("geosite:").or_else(|| lower.strip_prefix("rule-set:")) {
        let valid = !tag.is_empty()
            && tag.len() <= 64
            && tag.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '@' | '.'));
        return valid.then_some(lower);
    }
    if canonical_cidr_or_ip(&lower).is_some() {
        return None;
    }
    let normalized = lower.trim_end_matches('.');
    let (prefix, body) = if let Some(rest) = normalized.strip_prefix("+.") {
        ("+.", rest)
    } else if let Some(rest) = normalized.strip_prefix("*.") {
        ("*.", rest)
    } else if let Some(rest) = normalized.strip_prefix('.') {
        ("+.", rest)
    } else {
        ("", normalized)
    };
    if body.is_empty() {
        return None;
    }
    let valid_body = body.split('.').all(|label| label == "*" || valid_host_label(label));
    valid_body.then(|| format!("{prefix}{body}"))
}

pub fn normalize_fake_ip_filters(items: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    items
        .iter()
        .filter_map(|raw| canonical_fake_ip_filter(raw))
        .filter(|v| seen.insert(v.clone()))
        .take(MAX_FAKE_IP_FILTERS)
        .collect()
}

pub fn parse_bypass_token(raw: &str) -> Option<BypassEntry> {
    let s = raw.trim();
    if s.is_empty() || s.starts_with('#') {
        return None;
    }
    if let Some((kind_raw, rest)) = s.split_once(',') {
        let payload = rest.split(',').next()?.trim();
        let kind = match kind_raw.trim().to_ascii_uppercase().as_str() {
            "DOMAIN" => "domain",
            "DOMAIN-SUFFIX" => "suffix",
            "DOMAIN-KEYWORD" => "keyword",
            "IP-CIDR" | "IP-CIDR6" => "cidr",
            _ => return None,
        };
        let value = if kind == "cidr" {
            canonical_cidr_or_ip(payload)?
        } else {
            canonical_value(kind, payload)?
        };
        return Some(BypassEntry { kind: kind.into(), value, dns: vec![], enabled: true, note: String::new() });
    }
    if let Some(cidr) = canonical_cidr_or_ip(s) {
        return Some(BypassEntry { kind: "cidr".into(), value: cidr, dns: vec![], enabled: true, note: String::new() });
    }
    if s.starts_with("*.") || s.starts_with("+.") || s.starts_with('.') {
        let value = canonical_value("suffix", s)?;
        return Some(BypassEntry { kind: "suffix".into(), value, dns: vec![], enabled: true, note: String::new() });
    }
    let host = s
        .split_once("://")
        .map_or(s, |(_, after)| after)
        .split(['/', '?', '#'])
        .next()
        .unwrap_or(s);
    let host = host.rsplit('@').next().unwrap_or(host);
    let host = if let Some(inner) = host.strip_prefix('[') {
        inner.split(']').next().unwrap_or(inner)
    } else if host.matches(':').count() == 1 {
        host.split(':').next().unwrap_or(host)
    } else {
        host
    };
    if let Some(cidr) = canonical_cidr_or_ip(host) {
        return Some(BypassEntry { kind: "cidr".into(), value: cidr, dns: vec![], enabled: true, note: String::new() });
    }
    let value = canonical_domain(host)?;
    Some(BypassEntry { kind: "domain".into(), value, dns: vec![], enabled: true, note: String::new() })
}

fn canonical_value(kind: &str, value: &str) -> Option<String> {
    match kind {
        "domain" => canonical_domain(value),
        "suffix" => canonical_domain(value.trim().trim_start_matches("+.").trim_start_matches("*.").trim_start_matches('.')),
        "keyword" => {
            let s = value.trim().to_ascii_lowercase();
            (!s.is_empty()
                && s.len() <= 64
                && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')))
            .then_some(s)
        }
        "cidr" => canonical_cidr(value),
        _ => None,
    }
}

pub fn normalize_entries(entries: &[BypassEntry]) -> Vec<BypassEntry> {
    let mut seen = HashSet::new();
    entries
        .iter()
        .filter_map(|e| {
            let kind = e.kind.trim().to_ascii_lowercase();
            let value = canonical_value(&kind, &e.value)?;
            seen.insert(format!("{kind}:{value}")).then(|| BypassEntry {
                dns: e
                    .dns
                    .iter()
                    .map(|d| d.trim().to_string())
                    .filter(|d| valid_dns_entry(d))
                    .take(MAX_ENTRY_DNS)
                    .collect(),
                note: crate::validate::label(&e.note).chars().take(MAX_NOTE_CHARS).collect(),
                enabled: e.enabled,
                kind,
                value,
            })
        })
        .take(MAX_BYPASS_ENTRIES)
        .collect()
}

fn cidr_rule(cidr: &str) -> String {
    let kind = if cidr.contains(':') { "IP-CIDR6" } else { "IP-CIDR" };
    format!("{kind},{cidr},DIRECT,no-resolve")
}

pub fn compile(cfg: &CustomConfig) -> BypassPlan {
    let mut plan = BypassPlan::default();
    let add_cidr = |plan: &mut BypassPlan, cidr: &str| {
        plan.rules.push(cidr_rule(cidr));
        plan.route_exclude.push(cidr.to_string());
    };
    if cfg.bypass_lan {
        for suffix in LAN_SUFFIXES {
            plan.rules.push(format!("DOMAIN-SUFFIX,{suffix},DIRECT"));
        }
        for cidr in LAN_CIDRS {
            add_cidr(&mut plan, cidr);
        }
    }
    if cfg.bypass_captive {
        for domain in CAPTIVE_DOMAINS {
            plan.fake_ip_filter.push(domain.to_string());
            plan.policy.push((domain.to_string(), vec!["system".to_string()]));
            plan.rules.push(format!("DOMAIN,{domain},DIRECT"));
        }
    }
    for entry in cfg.bypass.iter().filter(|e| e.enabled) {
        let dns = if entry.dns.is_empty() { vec!["system".to_string()] } else { entry.dns.clone() };
        match entry.kind.as_str() {
            "domain" => {
                plan.fake_ip_filter.push(entry.value.clone());
                plan.policy.push((entry.value.clone(), dns));
                plan.rules.push(format!("DOMAIN,{},DIRECT", entry.value));
            }
            "suffix" => {
                let key = format!("+.{}", entry.value);
                plan.fake_ip_filter.push(key.clone());
                plan.policy.push((key, dns));
                plan.rules.push(format!("DOMAIN-SUFFIX,{},DIRECT", entry.value));
            }
            "keyword" => plan.rules.push(format!("DOMAIN-KEYWORD,{},DIRECT", entry.value)),
            "cidr" => add_cidr(&mut plan, &entry.value),
            _ => {}
        }
    }
    let mut seen = HashSet::new();
    plan.route_exclude.retain(|c| seen.insert(c.clone()));
    plan
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(kind: &str, value: &str) -> BypassEntry {
        BypassEntry { kind: kind.into(), value: value.into(), dns: vec![], enabled: true, note: String::new() }
    }

    #[test]
    fn normalizes_masks_and_rejects_malformed_entries() {
        let out = normalize_entries(&[
            entry("cidr", "10.8.3.7/16"),
            entry("cidr", "2001:db8::1/32"),
            entry("suffix", "*.Corp.COM"),
            entry("domain", "oa.corp.com."),
            entry("domain", "bad domain"),
            entry("cidr", "10.0.0.0/33"),
            entry("keyword", "ji ra"),
            entry("shell", "x"),
            entry("cidr", "10.8.0.0/16"),
        ]);
        let pairs: Vec<_> = out.iter().map(|e| (e.kind.as_str(), e.value.as_str())).collect();
        assert_eq!(
            pairs,
            vec![("cidr", "10.8.0.0/16"), ("cidr", "2001:db8::/32"), ("suffix", "corp.com"), ("domain", "oa.corp.com")]
        );
    }

    #[test]
    fn drops_invalid_per_entry_dns() {
        let mut e = entry("suffix", "corp.com");
        e.dns = vec!["10.0.0.53".into(), "rm -rf".into(), "system".into()];
        assert_eq!(normalize_entries(&[e])[0].dns, vec!["10.0.0.53", "system"]);
    }

    #[test]
    fn compiles_each_kind_into_all_touch_points() {
        let mut corp = entry("suffix", "corp.com");
        corp.dns = vec!["10.0.0.53".into()];
        let mut off = entry("domain", "off.example.com");
        off.enabled = false;
        let cfg = CustomConfig {
            bypass_lan: false,
            bypass_captive: false,
            bypass: vec![corp, entry("domain", "oa.x.com"), entry("cidr", "10.8.0.0/16"), entry("keyword", "jira"), off],
            ..CustomConfig::default()
        };
        let plan = compile(&cfg);
        assert_eq!(plan.fake_ip_filter, vec!["+.corp.com", "oa.x.com"]);
        assert_eq!(
            plan.policy,
            vec![("+.corp.com".to_string(), vec!["10.0.0.53".to_string()]), ("oa.x.com".to_string(), vec!["system".to_string()])]
        );
        assert_eq!(
            plan.rules,
            vec![
                "DOMAIN-SUFFIX,corp.com,DIRECT",
                "DOMAIN,oa.x.com,DIRECT",
                "IP-CIDR,10.8.0.0/16,DIRECT,no-resolve",
                "DOMAIN-KEYWORD,jira,DIRECT",
            ]
        );
        assert_eq!(plan.route_exclude, vec!["10.8.0.0/16"]);
    }

    #[test]
    fn lan_and_captive_presets_and_dedup_route_exclude() {
        let cfg = CustomConfig { bypass: vec![entry("cidr", "10.0.0.0/8")], ..CustomConfig::default() };
        let plan = compile(&cfg);
        assert_eq!(plan.route_exclude.len(), LAN_CIDRS.len());
        assert!(plan.rules.contains(&"IP-CIDR6,fc00::/7,DIRECT,no-resolve".to_string()));
        assert!(plan.fake_ip_filter.contains(&"captive.apple.com".to_string()));
        assert!(plan.rules.iter().all(|r| !r.starts_with("IP-CIDR") || r.ends_with(",no-resolve")));
    }

    #[test]
    fn normalizes_fake_ip_filters_and_parses_mixed_company_tokens() {
        let filters = normalize_fake_ip_filters(&[
            "*.Corp.COM".into(),
            "+.corp.com".into(),
            ".corp.com".into(),
            "time.*.com".into(),
            "GEOSITE:cn".into(),
            "DOMAIN-SUFFIX,internal.net,DIRECT".into(),
            "10.8.0.0/16".into(),
            "bad space".into(),
        ]);
        assert_eq!(filters, vec!["*.corp.com", "+.corp.com", "time.*.com", "geosite:cn", "+.internal.net"]);

        assert_eq!(parse_bypass_token("10.8.1.9").unwrap(), entry("cidr", "10.8.1.9/32"));
        assert_eq!(parse_bypass_token("172.16.5.2/12").unwrap(), entry("cidr", "172.16.0.0/12"));
        assert_eq!(parse_bypass_token("*.corp.local").unwrap(), entry("suffix", "corp.local"));
        assert_eq!(parse_bypass_token("https://oa.corp.com:8443/app").unwrap(), entry("domain", "oa.corp.com"));
        assert_eq!(parse_bypass_token("IP-CIDR,192.168.5.4/24,DIRECT").unwrap(), entry("cidr", "192.168.5.0/24"));
    }
}
