use super::models::{ComposedConfigResult, ConfigValidationIssue, CustomConfig};
use super::parser::InternalProxy;
use std::collections::HashSet;

const SELECT_GROUP: &str = "🚀 节点选择";
const AUTO_GROUP: &str = "⚡ 自动测速";
const FALLBACK_GROUP: &str = "♻️ 故障转移";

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

fn yaml_str(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string())
}

fn valid_dns_entry(entry: &str) -> bool {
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

fn validate_rule_line(rule: &str) -> bool {
    let trimmed = rule.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return true;
    }
    let upper = trimmed.to_ascii_uppercase();
    if upper.starts_with("MATCH,") {
        return trimmed.split(',').nth(1).is_some_and(|t| !t.trim().is_empty());
    }
    if upper.starts_with("AND,") || upper.starts_with("OR,") || upper.starts_with("NOT,") {
        return trimmed.contains('(') && trimmed.contains(')') && trimmed.rsplit(',').next().is_some_and(|t| !t.trim().is_empty());
    }
    let parts: Vec<&str> = trimmed.split(',').collect();
    parts.len() >= 3
        && parts[0].chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        && !parts[1].trim().is_empty()
        && !parts[2].trim().is_empty()
}

pub fn validate_custom_config(cfg: &CustomConfig, proxy_count: usize) -> Vec<ConfigValidationIssue> {
    let mut issues = Vec::new();
    let fake_ip = cfg.dns_enable && cfg.dns_enhanced_mode == "fake-ip";

    for (idx, raw) in cfg.custom_rules.iter().enumerate() {
        let rule = raw.trim();
        if rule.is_empty() || rule.starts_with('#') {
            continue;
        }
        let line = Some(idx + 1);
        if !validate_rule_line(rule) {
            issues.push(ConfigValidationIssue {
                severity: "error".into(),
                code: "INVALID_RULE_SYNTAX".into(),
                line,
                message: format!("第 {} 行规则格式不完整（需为 TYPE,PAYLOAD,TARGET）", idx + 1),
            });
            continue;
        }
        let upper = rule.to_ascii_uppercase();
        if fake_ip
            && upper.starts_with("GEOIP,")
            && !upper.ends_with(",NO-RESOLVE")
        {
            issues.push(ConfigValidationIssue {
                severity: "error".into(),
                code: "GEOIP_NO_RESOLVE".into(),
                line,
                message: format!(
                    "第 {} 行 GEOIP 规则在 Fake-IP 模式下缺少 ,no-resolve，可能触发 DNS 泄露",
                    idx + 1
                ),
            });
        }
    }

    for (label, list) in [("国内 DNS", &cfg.direct_dns), ("海外 DNS", &cfg.proxy_dns)] {
        for entry in list {
            if !valid_dns_entry(entry) {
                issues.push(ConfigValidationIssue {
                    severity: "warn".into(),
                    code: "INVALID_DNS_URL".into(),
                    line: None,
                    message: format!("{label} 上游格式无效：{entry}"),
                });
            }
        }
    }

    for (idx, line) in cfg.extra_yaml.lines().enumerate() {
        if line.starts_with('\t') {
            issues.push(ConfigValidationIssue {
                severity: "error".into(),
                code: "EXTRA_YAML_TAB".into(),
                line: Some(idx + 1),
                message: format!("附加 YAML 第 {} 行使用 Tab 缩进，请改为空格", idx + 1),
            });
        }
    }

    if proxy_count == 0 {
        issues.push(ConfigValidationIssue {
            severity: "warn".into(),
            code: "NO_PROXIES".into(),
            line: None,
            message: "当前未选择包含节点的订阅，将生成纯自定义覆写模板".into(),
        });
    }
    issues
}

fn rewrite_flow_name(trimmed_item: &str, new_name: &str) -> Option<String> {
    let body = trimmed_item.strip_prefix('{')?.strip_suffix('}')?;
    let mut out = Vec::new();
    let mut depth_brace = 0usize;
    let mut depth_bracket = 0usize;
    let mut quote: Option<char> = None;
    let mut escaped = false;
    let mut start = 0usize;
    let mut replaced = false;

    let push_seg = |seg: &str, out: &mut Vec<String>, replaced: &mut bool| {
        if let Some((k, _)) = seg.split_once(':') {
            let key = k.trim().trim_matches('"').trim_matches('\'');
            if key.eq_ignore_ascii_case("name") {
                out.push(format!("name: {}", yaml_str(new_name)));
                *replaced = true;
                return;
            }
        }
        out.push(seg.trim().to_string());
    };

    for (idx, ch) in body.char_indices() {
        if let Some(q) = quote {
            if escaped {
                escaped = false;
                continue;
            }
            if q == '"' && ch == '\\' {
                escaped = true;
            } else if ch == q {
                quote = None;
            }
            continue;
        }
        match ch {
            '"' | '\'' => quote = Some(ch),
            '{' => depth_brace += 1,
            '}' => depth_brace = depth_brace.saturating_sub(1),
            '[' => depth_bracket += 1,
            ']' => depth_bracket = depth_bracket.saturating_sub(1),
            ',' if depth_brace == 0 && depth_bracket == 0 => {
                push_seg(&body[start..idx], &mut out, &mut replaced);
                start = idx + 1;
            }
            _ => {}
        }
    }
    if start < body.len() {
        push_seg(&body[start..], &mut out, &mut replaced);
    }
    replaced.then(|| format!("  - {{{}}}", out.join(", ")))
}

fn rewrite_proxy_name(clash_yaml: &str, new_name: &str) -> String {
    let trimmed = clash_yaml.trim();
    if let Some(after) = trimmed.strip_prefix("- ") {
        if after.starts_with('{') && after.ends_with('}') && !clash_yaml.contains('\n') {
            if let Some(rewritten) = rewrite_flow_name(after, new_name) {
                return rewritten;
            }
        }
    }
    let mut replaced = false;
    let lines: Vec<String> = clash_yaml
        .lines()
        .map(|line| {
            if replaced {
                return line.to_string();
            }
            if let Some(after) = line.strip_prefix("  - ") {
                if let Some((k, _)) = after.split_once(':') {
                    if k.trim().trim_matches('"').trim_matches('\'').eq_ignore_ascii_case("name") {
                        replaced = true;
                        return format!("  - name: {}", yaml_str(new_name));
                    }
                }
            } else if let Some(after) = line.strip_prefix("    ") {
                if !after.starts_with(' ') {
                    if let Some((k, _)) = after.split_once(':') {
                        if k.trim().trim_matches('"').trim_matches('\'').eq_ignore_ascii_case("name") {
                            replaced = true;
                            return format!("    name: {}", yaml_str(new_name));
                        }
                    }
                }
            }
            line.to_string()
        })
        .collect();
    lines.join("\n")
}

fn deduplicate_proxies(proxies: &[InternalProxy]) -> Vec<(String, String)> {
    let mut seen: HashSet<String> = HashSet::with_capacity(proxies.len());
    let mut out = Vec::with_capacity(proxies.len());
    for proxy in proxies {
        let mut candidate = proxy.name.clone();
        let mut seq = 2usize;
        while !seen.insert(candidate.clone()) {
            candidate = format!("{} #{seq}", proxy.name);
            seq += 1;
        }
        let yaml = if candidate == proxy.name {
            proxy.clash_yaml.clone()
        } else {
            rewrite_proxy_name(&proxy.clash_yaml, &candidate)
        };
        out.push((candidate, yaml));
    }
    out
}

pub fn compose_clash_yaml(
    cfg_input: &CustomConfig,
    proxies: &[InternalProxy],
) -> ComposedConfigResult {
    let mut cfg = cfg_input.clone();
    cfg.normalize();
    let issues = validate_custom_config(&cfg, proxies.len());
    let deduped = deduplicate_proxies(proxies);

    let mut out = String::with_capacity(4096 + deduped.len() * 180);
    out.push_str("# Generated by Clearpath Custom Config Studio (Mihomo v1.19+ compatible)\n");
    out.push_str(&format!("mixed-port: {}\n", cfg.mixed_port));
    out.push_str(&format!("allow-lan: {}\n", cfg.allow_lan));
    out.push_str(&format!("mode: {}\n", cfg.mode));
    out.push_str("log-level: info\n");
    out.push_str(&format!("ipv6: {}\n", cfg.ipv6));
    out.push_str(&format!("tcp-concurrent: {}\n", cfg.tcp_concurrent));
    out.push_str(&format!("keep-alive-idle: {}\n", cfg.keep_alive_idle));
    out.push_str(&format!("keep-alive-interval: {}\n", cfg.keep_alive_interval));
    out.push_str(&format!("global-client-fingerprint: {}\n", cfg.client_fingerprint));
    out.push_str("find-process-mode: off\n");

    if cfg.tun_enable {
        out.push_str("\ntun:\n");
        out.push_str("  enable: true\n");
        out.push_str(&format!("  stack: {}\n", cfg.tun_stack));
        out.push_str("  auto-route: true\n");
        out.push_str("  auto-detect-interface: true\n");
        out.push_str("  dns-hijack:\n");
        out.push_str("    - any:53\n");
    }

    if cfg.sniffer_enable {
        out.push_str("\nsniffer:\n");
        out.push_str("  enable: true\n");
        out.push_str("  force-dns-mapping: true\n");
        out.push_str("  parse-pure-ip: true\n");
        out.push_str("  override-destination: false\n");
        out.push_str("  sniff:\n");
        out.push_str("    HTTP:\n");
        out.push_str("      ports: [80, 8080-8880]\n");
        out.push_str("      override-destination: true\n");
        out.push_str("    TLS:\n");
        out.push_str("      ports: [443, 8443]\n");
        out.push_str("    QUIC:\n");
        out.push_str("      ports: [443, 8443]\n");
        out.push_str("  skip-domain:\n");
        out.push_str("    - Mijia Cloud\n");
        out.push_str("    - +.push.apple.com\n");
    }

    if cfg.dns_enable {
        out.push_str("\ndns:\n");
        out.push_str("  enable: true\n");
        out.push_str(&format!("  ipv6: {}\n", cfg.ipv6));
        out.push_str("  listen: :53\n");
        out.push_str(&format!("  enhanced-mode: {}\n", cfg.dns_enhanced_mode));
        if cfg.dns_enhanced_mode == "fake-ip" {
            out.push_str("  fake-ip-range: 198.18.0.1/16\n");
            out.push_str("  fake-ip-filter-mode: blacklist\n");
            out.push_str("  fake-ip-filter:\n");
            for item in FAKE_IP_FILTERS {
                out.push_str(&format!("    - {}\n", yaml_str(item)));
            }
        }
        out.push_str("  cache-algorithm: arc\n");
        out.push_str("  prefer-h3: false\n");
        out.push_str("  respect-rules: true\n");
        out.push_str("  default-nameserver:\n");
        out.push_str("    - 223.5.5.5\n");
        out.push_str("    - 119.29.29.29\n");
        out.push_str("  proxy-server-nameserver:\n");
        for dns in &cfg.direct_dns {
            out.push_str(&format!("    - {}\n", yaml_str(dns)));
        }
        out.push_str("  direct-nameserver:\n");
        for dns in &cfg.direct_dns {
            out.push_str(&format!("    - {}\n", yaml_str(dns)));
        }
        out.push_str("  direct-nameserver-follow-policy: false\n");
        out.push_str("  nameserver:\n");
        for dns in &cfg.proxy_dns {
            out.push_str(&format!("    - {}\n", yaml_str(dns)));
        }
        out.push_str("  nameserver-policy:\n");
        out.push_str("    'geosite:cn,private':\n");
        for dns in &cfg.direct_dns {
            out.push_str(&format!("      - {}\n", yaml_str(dns)));
        }
        out.push_str("  fallback: []\n");
    }

    if !deduped.is_empty() {
        out.push_str("\nproxies:\n");
        for (_, yaml) in &deduped {
            out.push_str(yaml);
            out.push('\n');
        }

        out.push_str("\nproxy-groups:\n");
        out.push_str(&format!("  - name: {}\n", yaml_str(SELECT_GROUP)));
        out.push_str("    type: select\n");
        out.push_str("    proxies:\n");
        out.push_str(&format!("      - {}\n", yaml_str(AUTO_GROUP)));
        out.push_str(&format!("      - {}\n", yaml_str(FALLBACK_GROUP)));
        out.push_str("      - DIRECT\n");
        for (name, _) in &deduped {
            out.push_str(&format!("      - {}\n", yaml_str(name)));
        }

        out.push_str(&format!("  - name: {}\n", yaml_str(AUTO_GROUP)));
        out.push_str("    type: url-test\n");
        out.push_str("    url: https://www.gstatic.com/generate_204\n");
        out.push_str("    interval: 300\n");
        out.push_str("    tolerance: 50\n");
        out.push_str("    proxies:\n");
        for (name, _) in &deduped {
            out.push_str(&format!("      - {}\n", yaml_str(name)));
        }

        out.push_str(&format!("  - name: {}\n", yaml_str(FALLBACK_GROUP)));
        out.push_str("    type: fallback\n");
        out.push_str("    url: https://www.gstatic.com/generate_204\n");
        out.push_str("    interval: 300\n");
        out.push_str("    proxies:\n");
        for (name, _) in &deduped {
            out.push_str(&format!("      - {}\n", yaml_str(name)));
        }
    }

    let mut rules: Vec<String> = Vec::new();
    let mut seen_rules: HashSet<String> = HashSet::new();
    let mut push_rule = |rule: String| {
        let key = rule.to_ascii_uppercase();
        if seen_rules.insert(key) {
            rules.push(rule);
        }
    };

    if cfg.block_quic {
        push_rule("AND,((NETWORK,UDP),(DST-PORT,443)),REJECT".to_string());
    }
    for custom in &cfg.custom_rules {
        let trimmed = custom.trim();
        if !trimmed.is_empty() && !trimmed.starts_with('#') {
            push_rule(trimmed.to_string());
        }
    }
    if cfg.cn_direct {
        push_rule("DOMAIN-SUFFIX,cn,DIRECT".to_string());
        push_rule("GEOSITE,CN,DIRECT".to_string());
        push_rule("GEOIP,PRIVATE,DIRECT,no-resolve".to_string());
        push_rule("GEOIP,CN,DIRECT,no-resolve".to_string());
    }
    let has_match = rules
        .iter()
        .any(|r| r.to_ascii_uppercase().starts_with("MATCH,"));
    if !has_match {
        let target = if deduped.is_empty() {
            "DIRECT"
        } else {
            SELECT_GROUP
        };
        rules.push(format!("MATCH,{target}"));
    }

    out.push_str("\nrules:\n");
    for rule in &rules {
        out.push_str(&format!("  - {}\n", yaml_str(rule)));
    }

    let extra = cfg.extra_yaml.trim();
    if !extra.is_empty() {
        out.push_str("\n# Custom extra YAML\n");
        out.push_str(extra);
        out.push('\n');
    }

    ComposedConfigResult {
        yaml: out,
        proxy_count: deduped.len(),
        rule_count: rules.len(),
        issues,
        saved_path: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::subscription::parser::parse_subscription_content;

    #[test]
    fn flags_geoip_without_no_resolve_under_fake_ip_and_tab_indent() {
        let cfg = CustomConfig {
            custom_rules: vec![
                "GEOIP,CN,DIRECT".into(),
                "GEOIP,US,PROXY,no-resolve".into(),
                "BROKEN_RULE".into(),
            ],
            extra_yaml: "\tbad: indent".into(),
            ..CustomConfig::default()
        };
        let issues = validate_custom_config(&cfg, 1);
        assert!(issues.iter().any(|i| i.code == "GEOIP_NO_RESOLVE" && i.line == Some(1)));
        assert!(issues.iter().any(|i| i.code == "INVALID_RULE_SYNTAX" && i.line == Some(3)));
        assert!(issues.iter().any(|i| i.code == "EXTRA_YAML_TAB" && i.line == Some(1)));
    }

    #[test]
    fn deduplicates_proxy_names_and_composes_valid_clash_config() {
        let parsed = parse_subscription_content(
            "proxies:\n  - {name: \"US-1\", type: vless, server: 203.0.113.1, port: 443, uuid: u1}\n  - {name: \"US-1\", type: vless, server: 203.0.113.2, port: 443, uuid: u2}\n",
        )
        .unwrap();
        let cfg = CustomConfig::default();
        let res = compose_clash_yaml(&cfg, &parsed.proxies);
        assert_eq!(res.proxy_count, 2);
        assert!(res.issues.is_empty());
        assert!(res.yaml.contains("name: \"US-1 #2\""));
        assert!(res.yaml.contains("- \"US-1 #2\""));
        assert!(res.yaml.contains("GEOIP,CN,DIRECT,no-resolve"));
        assert!(res.yaml.contains("AND,((NETWORK,UDP),(DST-PORT,443)),REJECT"));
    }
}
