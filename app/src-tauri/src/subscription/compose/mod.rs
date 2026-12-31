mod ai_guard;
pub mod chain;
mod dns;
pub mod merge;
mod rules;
mod tun;

use super::bypass;
use super::models::{ComposedConfigResult, ConfigValidationIssue, CustomConfig};
use super::parser::InternalProxy;
use rules::validate_rule_line;
use std::collections::{HashMap, HashSet};

pub use ai_guard::{is_ai_session_host, AI_SESSION_HOSTS};
pub use chain::{probe_candidates, probe_port, PROBE_GROUP, PROBE_LISTENER, RELAY_POOL};
pub use dns::valid_dns_entry;
pub use tun::default_mtu;

pub const SELECT_GROUP: &str = "🚀 节点选择";
pub const AI_GROUP: &str = "🤖 AI 服务";
pub const AUTO_GROUP: &str = "⚡ 自动测速";
pub const FALLBACK_GROUP: &str = "♻️ 故障转移";
pub const PROBE_URL: &str = "http://cp.cloudflare.com/generate_204";

fn is_ai_blocked_region(name: &str) -> bool {
    let (flag, _) = super::parser::infer_flag_and_city(name, "");
    matches!(flag.as_str(), "🇭🇰" | "🇲🇴" | "🇨🇳" | "🇷🇺" | "🇧🇾" | "🇮🇷" | "🇰🇵")
}

fn write_ai_group(out: &mut String, chained: &[(String, String)], deduped: &[(String, String)]) {
    out.push_str(&format!("  - name: {}\n    type: select\n    proxies:\n", yaml_str(AI_GROUP)));
    let (supported, blocked): (Vec<&str>, Vec<&str>) = deduped
        .iter()
        .map(|(n, _)| n.as_str())
        .partition(|n| !is_ai_blocked_region(n));
    // 含链式落地时优先锁落地；混合港/俄与美日新订阅时默认定在首个可用地区单节点防跨 ASN 横跳；全洁净订阅默认跟随主选择。
    let pin_supported_first = chained.is_empty() && !blocked.is_empty() && !supported.is_empty();
    for (name, _) in chained {
        out.push_str(&format!("      - {}\n", yaml_str(name)));
    }
    if pin_supported_first {
        for name in &supported {
            out.push_str(&format!("      - {}\n", yaml_str(name)));
        }
        out.push_str(&format!("      - {}\n", yaml_str(SELECT_GROUP)));
        for name in &blocked {
            out.push_str(&format!("      - {}\n", yaml_str(name)));
        }
    } else {
        out.push_str(&format!("      - {}\n", yaml_str(SELECT_GROUP)));
        for name in supported.iter().chain(blocked.iter()) {
            out.push_str(&format!("      - {}\n", yaml_str(name)));
        }
    }
}

pub(super) fn yaml_str(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string())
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
    if let Ok(extra_val) = yaml_serde::from_str::<yaml_serde::Value>(cfg.extra_yaml.trim()) {
        if let Some(raw) = extra_val.get("dns").and_then(|d| d.get("fake-ip-range")).and_then(|v| v.as_str()) {
            let valid = raw.trim().split_once('/').is_some_and(|(ip, len)| {
                ip.parse::<std::net::Ipv4Addr>().is_ok() && len.parse::<u8>().is_ok_and(|n| n <= 29)
            });
            if !valid {
                issues.push(ConfigValidationIssue {
                    severity: "error".into(),
                    code: "INVALID_FAKE_IP_RANGE".into(),
                    line: None,
                    message: format!("附加 YAML 中 dns.fake-ip-range 无效或前缀大于 /29：{raw}"),
                });
            }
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

fn split_flow_segments(body: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let (mut depth_brace, mut depth_bracket) = (0usize, 0usize);
    let mut quote: Option<char> = None;
    let mut escaped = false;
    let mut start = 0usize;
    for (idx, ch) in body.char_indices() {
        if let Some(q) = quote {
            if escaped {
                escaped = false;
            } else if q == '"' && ch == '\\' {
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
                out.push(&body[start..idx]);
                start = idx + 1;
            }
            _ => {}
        }
    }
    if start < body.len() {
        out.push(&body[start..]);
    }
    out
}

fn field_key(seg: &str) -> Option<String> {
    let (k, _) = seg.split_once(':')?;
    Some(k.trim().trim_matches('"').trim_matches('\'').to_ascii_lowercase())
}

pub(super) fn set_proxy_field(clash_yaml: &str, key: &str, value: &str, append: bool) -> String {
    let entry = format!("{key}: {}", yaml_str(value));
    let trimmed = clash_yaml.trim();
    if let Some(body) = trimmed
        .strip_prefix("- ")
        .filter(|_| !clash_yaml.contains('\n'))
        .and_then(|a| a.strip_prefix('{'))
        .and_then(|a| a.strip_suffix('}'))
    {
        let mut replaced = false;
        let mut segs: Vec<String> = split_flow_segments(body)
            .into_iter()
            .map(|seg| {
                if !replaced && field_key(seg).as_deref() == Some(key) {
                    replaced = true;
                    entry.clone()
                } else {
                    seg.trim().to_string()
                }
            })
            .filter(|seg| !seg.is_empty())
            .collect();
        if !replaced && !append {
            return clash_yaml.to_string();
        }
        if !replaced {
            segs.push(entry);
        }
        return format!("  - {{{}}}", segs.join(", "));
    }
    let mut replaced = false;
    let mut lines: Vec<String> = clash_yaml
        .lines()
        .map(|line| {
            if replaced {
                return line.to_string();
            }
            let prefix = if line.starts_with("  - ") {
                "  - "
            } else if line.starts_with("    ") && !line[4..].starts_with(' ') {
                "    "
            } else {
                return line.to_string();
            };
            if field_key(&line[prefix.len()..]).as_deref() == Some(key) {
                replaced = true;
                return format!("{prefix}{entry}");
            }
            line.to_string()
        })
        .collect();
    if !replaced && append {
        lines.push(format!("    {entry}"));
    }
    lines.join("\n")
}

const FINGERPRINT_PROTOCOLS: [&str; 3] = ["vless", "vmess", "trojan"];

fn has_proxy_field(clash_yaml: &str, key: &str) -> bool {
    let trimmed = clash_yaml.trim();
    if let Some(body) = trimmed
        .strip_prefix("- {")
        .filter(|_| !clash_yaml.contains('\n'))
        .and_then(|b| b.strip_suffix('}'))
    {
        return split_flow_segments(body).into_iter().any(|seg| field_key(seg).as_deref() == Some(key));
    }
    clash_yaml.lines().any(|line| {
        line.strip_prefix("  - ")
            .or_else(|| line.strip_prefix("    ").filter(|r| !r.starts_with(' ')))
            .and_then(field_key)
            .as_deref()
            == Some(key)
    })
}

fn proxy_field_value(clash_yaml: &str, key: &str) -> Option<String> {
    let trimmed = clash_yaml.trim();
    if let Some(body) = trimmed
        .strip_prefix("- {")
        .filter(|_| !clash_yaml.contains('\n'))
        .and_then(|b| b.strip_suffix('}'))
    {
        for seg in split_flow_segments(body) {
            if field_key(seg).as_deref() == Some(key) {
                return seg.split_once(':').map(|(_, v)| v.trim().trim_matches('"').trim_matches('\'').to_string());
            }
        }
        return None;
    }
    for line in clash_yaml.lines() {
        let Some(rest) = line
            .strip_prefix("  - ")
            .or_else(|| line.strip_prefix("    ").filter(|r| !r.starts_with(' ')))
        else {
            continue;
        };
        if field_key(rest).as_deref() == Some(key) {
            return rest.split_once(':').map(|(_, v)| v.trim().trim_matches('"').trim_matches('\'').to_string());
        }
    }
    None
}

fn snippet_uses_tls(protocol: &str, clash_yaml: &str) -> bool {
    if protocol == "trojan" {
        return true;
    }
    if protocol != "vless" && protocol != "vmess" {
        return false;
    }
    proxy_field_value(clash_yaml, "tls").is_some_and(|v| v.eq_ignore_ascii_case("true"))
        || has_proxy_field(clash_yaml, "reality-opts")
}

fn deduplicate_proxies(proxies: &[InternalProxy], fingerprint: &str) -> Vec<(String, String)> {
    let mut seen: HashSet<String> = HashSet::with_capacity(proxies.len());
    // Once a name is taken it stays taken. Resume at its next suffix even when the
    // original source already uses numbered names, instead of scanning from #2.
    let mut next: HashMap<&str, usize> = HashMap::new();
    let mut out = Vec::with_capacity(proxies.len());
    for proxy in proxies {
        let mut candidate = proxy.name.clone();
        if !seen.insert(candidate.clone()) {
            let seq = next.entry(&proxy.name).or_insert(2);
            loop {
                candidate = format!("{} #{seq}", proxy.name);
                *seq += 1;
                if seen.insert(candidate.clone()) {
                    break;
                }
            }
        }
        let mut yaml = if candidate == proxy.name {
            proxy.clash_yaml.clone()
        } else {
            set_proxy_field(&proxy.clash_yaml, "name", &candidate, false)
        };
        if FINGERPRINT_PROTOCOLS.contains(&proxy.protocol.as_str())
            && snippet_uses_tls(&proxy.protocol, &yaml)
            && !has_proxy_field(&yaml, "client-fingerprint")
        {
            yaml = set_proxy_field(&yaml, "client-fingerprint", fingerprint, true);
        }
        out.push((candidate, yaml));
    }
    out
}

pub(super) fn server_is_ipv6(server: &str) -> bool {
    let host = server.trim().trim_start_matches('[').trim_end_matches(']');
    !host.is_empty() && host.contains(':')
}

pub(super) fn extra_disables_dns_ipv6(extra_yaml: &str) -> bool {
    let trimmed = extra_yaml.trim();
    !trimmed.is_empty()
        && yaml_serde::from_str::<yaml_serde::Value>(trimmed)
            .ok()
            .and_then(|v| v.get("dns")?.get("ipv6")?.as_bool())
            == Some(false)
}

/// 全局段（端口、性能参数、TUN、嗅探、DNS）——精简合成与保留订阅分组两种模式共用。
pub(super) fn write_base(
    out: &mut String,
    cfg: &CustomConfig,
    plan: &bypass::BypassPlan,
    top_ipv6: bool,
) {
    out.push_str(&format!("mixed-port: {}\n", cfg.mixed_port));
    out.push_str(&format!("allow-lan: {}\n", cfg.allow_lan));
    out.push_str(&format!("mode: {}\n", cfg.mode));
    // info 级会为每条连接写一行日志，长时间挂机拖慢内核并刷盘
    out.push_str("log-level: warning\n");
    out.push_str(&format!("ipv6: {top_ipv6}\n"));
    out.push_str(&format!("tcp-concurrent: {}\n", cfg.tcp_concurrent));
    out.push_str("unified-delay: true\n");
    out.push_str("disable-keep-alive: false\n");
    out.push_str(&format!("keep-alive-idle: {}\n", cfg.keep_alive_idle));
    out.push_str(&format!("keep-alive-interval: {}\n", cfg.keep_alive_interval));
    out.push_str(&format!("find-process-mode: {}\n", cfg.find_process_mode));
    out.push_str("profile:\n  store-selected: true\n  store-fake-ip: true\n");
    out.push_str("geo-auto-update: true\ngeo-update-interval: 24\n");
    tun::write_tun(out, cfg, plan);
    if cfg.sniffer_enable {
        out.push_str("\nsniffer:\n  enable: true\n  force-dns-mapping: true\n  parse-pure-ip: true\n  override-destination: false\n  sniff:\n    HTTP:\n      ports: [80, 8080-8880]\n      override-destination: true\n    TLS:\n      ports: [443, 8443]\n    QUIC:\n      ports: [443, 8443]\n  skip-domain:\n    - Mijia Cloud\n    - dlg.io.mi.com\n    - +.push.apple.com\n    - +.oray.com\n    - +.sunlogin.net\n");
    }
    dns::write_dns(out, cfg, plan);
}

pub fn compose_clash_yaml(
    cfg_input: &CustomConfig,
    proxies: &[InternalProxy],
    pool: &[InternalProxy],
) -> ComposedConfigResult {
    let mut cfg = cfg_input.clone();
    cfg.normalize();
    let mut issues = validate_custom_config(&cfg, proxies.len());
    let own: HashSet<&str> = proxies.iter().map(|p| p.name.as_str()).collect();
    let all: Vec<InternalProxy> = proxies.iter().chain(pool.iter().filter(|p| !own.contains(p.name.as_str()))).cloned().collect();
    let deduped = deduplicate_proxies(&all, &cfg.client_fingerprint);
    let chain::Chained { proxies: chained, parts: chain_parts, pool: relay_pool } = chain::build_chains(&cfg, &deduped, &mut issues);
    let plan = bypass::compile(&cfg);
    let auto_members: Vec<&str> = chained
        .iter()
        .map(|(n, _)| n.as_str())
        .chain(deduped.iter().map(|(n, _)| n.as_str()).filter(|n| !chain_parts.contains(*n)))
        .collect();

    let has_v6_proxy = deduped
        .iter()
        .chain(&chained)
        .any(|(_, y)| proxy_field_value(y, "server").is_some_and(|s| server_is_ipv6(&s)));
    let top_ipv6 = cfg.ipv6 || has_v6_proxy;
    let client_ipv6 = cfg.ipv6 && !extra_disables_dns_ipv6(&cfg.extra_yaml);
    let force_direct_v4 = top_ipv6 && !client_ipv6;

    let mut out = String::with_capacity(4096 + deduped.len() * 180);
    let mut listeners = String::new();
    out.push_str("# Generated by Clearpath Custom Config Studio (Mihomo v1.19+ compatible)\n");
    write_base(&mut out, &cfg, &plan, top_ipv6);

    if !deduped.is_empty() {
        out.push_str("\nproxies:\n");
        for (_, yaml) in deduped.iter().chain(&chained) {
            out.push_str(yaml);
            out.push('\n');
        }
        if force_direct_v4 && !deduped.iter().any(|(n, _)| n.eq_ignore_ascii_case(rules::DIRECT_V4)) {
            out.push_str("  - {name: \"DIRECT-V4\", type: direct, ip-version: ipv4}\n");
        }

        out.push_str("\nproxy-groups:\n");
        out.push_str(&format!("  - name: {}\n", yaml_str(SELECT_GROUP)));
        out.push_str("    type: select\n");
        out.push_str("    proxies:\n");
        for (name, _) in &chained {
            out.push_str(&format!("      - {}\n", yaml_str(name)));
        }
        out.push_str(&format!("      - {}\n", yaml_str(AUTO_GROUP)));
        out.push_str(&format!("      - {}\n", yaml_str(FALLBACK_GROUP)));
        out.push_str("      - DIRECT\n");
        for (name, _) in &deduped {
            out.push_str(&format!("      - {}\n", yaml_str(name)));
        }

        write_ai_group(&mut out, &chained, &deduped);

        out.push_str(&format!("  - name: {}\n", yaml_str(AUTO_GROUP)));
        out.push_str("    type: url-test\n");
        out.push_str(&format!("    url: {PROBE_URL}\n"));
        out.push_str("    interval: 300\n");
        out.push_str("    tolerance: 50\n");
        out.push_str("    proxies:\n");
        for name in &auto_members {
            out.push_str(&format!("      - {}\n", yaml_str(name)));
        }

        out.push_str(&format!("  - name: {}\n", yaml_str(FALLBACK_GROUP)));
        out.push_str("    type: fallback\n");
        out.push_str(&format!("    url: {PROBE_URL}\n"));
        out.push_str("    interval: 300\n");
        out.push_str("    proxies:\n");
        for name in &auto_members {
            out.push_str(&format!("      - {}\n", yaml_str(name)));
        }
        chain::write_pool_group(&mut out, &relay_pool);
        let probe: Vec<&str> = deduped.iter().chain(&chained).map(|(n, _)| n.as_str()).collect();
        chain::write_probe(&mut out, &mut listeners, &probe, cfg.mixed_port);
        out.push_str(&format!(
            "  - name: GLOBAL\n    type: select\n    proxies:\n      - {}\n      - {}\n",
            yaml_str(SELECT_GROUP),
            yaml_str(AI_GROUP)
        ));
    } else if force_direct_v4 {
        out.push_str("\nproxies:\n  - {name: \"DIRECT-V4\", type: direct, ip-version: ipv4}\n");
    }
    out.push_str(&listeners);

    let rules = rules::build_rules(
        &cfg,
        &plan,
        if deduped.is_empty() { "DIRECT" } else { SELECT_GROUP },
        (!deduped.is_empty()).then_some(AI_GROUP),
        force_direct_v4,
    );
    out.push_str("\nrules:\n");
    for rule in &rules {
        out.push_str(&format!("  - {}\n", yaml_str(rule)));
    }

    let yaml = merge::apply_extra_yaml(&out, &cfg.extra_yaml, &mut issues);

    ComposedConfigResult {
        yaml,
        proxy_count: deduped.len() + chained.len(),
        rule_count: rules.len(),
        issues,
        saved_path: None,
    }
}

pub fn compose_for_profile(
    cfg_input: &CustomConfig,
    raw_content: Option<&str>,
    format: Option<&str>,
    proxies: &[InternalProxy],
    pool: &[InternalProxy],
) -> ComposedConfigResult {
    let mut cfg = cfg_input.clone();
    cfg.normalize();
    if cfg.compose_mode == "merge" && format == Some("clash") {
        if let Some(raw) = raw_content {
            if let Some(merged) = merge::try_merge_clash_yaml(raw, &cfg, pool) {
                return merged;
            }
        }
    }
    compose_clash_yaml(&cfg, proxies, pool)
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
        let res = compose_clash_yaml(&cfg, &parsed.proxies, &[]);
        assert_eq!(res.proxy_count, 2);
        assert!(res.issues.is_empty());
        assert!(res.yaml.contains("name: \"US-1 #2\""));
        assert!(res.yaml.contains("- \"US-1 #2\""));
        assert!(res.yaml.contains("GEOIP,CN,DIRECT,no-resolve"));
        assert!(res.yaml.contains("AND,((NETWORK,UDP),(DST-PORT,443),(NOT,((OR,((GEOSITE,CN),(GEOIP,CN,no-resolve)))))),REJECT"));
        assert!(res.yaml.contains("unified-delay: true\n"));
        assert!(res.yaml.contains("disable-keep-alive: false\n"));
        assert!(res.yaml.contains(&format!("url: {PROBE_URL}\n")));
        assert!(res.yaml.contains("GEOSITE,category-ai-!cn,🤖 AI 服务"));
        assert!(res.yaml.contains("  - name: GLOBAL\n    type: select\n    proxies:\n      - \"🚀 节点选择\"\n"));
    }

    #[test]
    fn chains_landing_through_relay_for_flow_and_block_snippets() {
        let parsed = parse_subscription_content(
            "proxies:\n  - {name: \"HK-中转\", type: ss, server: 203.0.113.1, port: 443, cipher: aes-128-gcm, password: p}\n  - name: \"US-落地\"\n    type: vless\n    server: 198.51.100.9\n    port: 443\n    uuid: u1\n    dialer-proxy: stale\n  - {name: \"JP\", type: vless, server: 198.51.100.7, port: 443, uuid: u2}\n",
        )
        .unwrap();
        let cfg = CustomConfig {
            chains: vec![
                super::super::models::ProxyChain { relay: "HK-中转".into(), landing: "US-落地".into(), enabled: true },
                super::super::models::ProxyChain { relay: "HK-中转".into(), landing: "gone".into(), enabled: true },
            ],
            ..CustomConfig::default()
        };
        let res = compose_clash_yaml(&cfg, &parsed.proxies, &[]);
        assert_eq!(res.proxy_count, 4);
        let doc: yaml_serde::Value = yaml_serde::from_str(&res.yaml).unwrap();
        let proxies = doc["proxies"].as_sequence().unwrap();
        let chained = proxies.iter().find(|p| p["name"].as_str() == Some("⛓ HK-中转 → US-落地")).unwrap();
        assert_eq!(chained["type"].as_str(), Some("vless"));
        assert_eq!(chained["dialer-proxy"].as_str(), Some("HK-中转"));
        assert!(res.issues.iter().any(|i| i.code == "CHAIN_NODE_MISSING"));
        let select = res.yaml.split("type: select\n    proxies:\n").nth(1).unwrap();
        assert!(select.starts_with("      - \"⛓ HK-中转 → US-落地\"\n"));
        let auto = res.yaml.split("type: url-test").nth(1).unwrap().split("  - name:").next().unwrap();
        assert!(auto.contains("\"JP\"") && !auto.contains("- \"US-落地\"") && !auto.contains("- \"HK-中转\""));

        let looped = parse_subscription_content(
            "proxies:\n  - {name: \"A直出\", type: ss, server: A.example.com, port: 443, cipher: aes-128-gcm, password: p}\n  - {name: \"A到B\", type: ss, server: a.example.com, port: 8443, cipher: aes-128-gcm, password: p}\n  - {name: \"JP\", type: vless, server: 198.51.100.7, port: 443, uuid: u2}\n",
        )
        .unwrap();
        let loop_cfg = CustomConfig {
            chains: vec![super::super::models::ProxyChain { relay: "A到B".into(), landing: "A直出".into(), enabled: true }],
            ..CustomConfig::default()
        };
        let res = compose_clash_yaml(&loop_cfg, &looped.proxies, &[]);
        assert_eq!(res.proxy_count, 3);
        assert!(!res.yaml.contains("dialer-proxy"));
        assert!(res.issues.iter().any(|i| i.code == "CHAIN_SAME_ENTRY"));
        let auto = res.yaml.split("type: url-test").nth(1).unwrap().split("  - name:").next().unwrap();
        assert!(auto.contains("\"A直出\"") && auto.contains("\"A到B\""));

        let flow = set_proxy_field("  - {\"name\":\"A\",\"type\":\"ss\"}", "dialer-proxy", "R", true);
        assert_eq!(flow, "  - {\"name\":\"A\", \"type\":\"ss\", dialer-proxy: \"R\"}");
    }

    #[test]
    fn bypass_plan_lands_before_quic_block_and_in_dns_and_tun() {
        let cfg = CustomConfig {
            bypass: vec![super::super::models::BypassEntry {
                kind: "suffix".into(),
                value: "corp.com".into(),
                dns: vec!["10.0.0.53".into()],
                enabled: true,
                note: String::new(),
            }],
            ..CustomConfig::default()
        };
        let res = compose_clash_yaml(&cfg, &[], &[]);
        assert!(res.yaml.contains("  route-exclude-address:\n    - 10.0.0.0/8\n"));
        assert!(res.yaml.contains("    - \"+.corp.com\"\n"));
        assert!(res.yaml.contains("    \"+.corp.com\":\n      - \"10.0.0.53\"\n"));
        let rules = res.yaml.split("\nrules:\n").nth(1).unwrap();
        let corp = rules.find("DOMAIN-SUFFIX,corp.com,DIRECT").unwrap();
        assert!(corp < rules.find("DST-PORT,443").unwrap());
        assert_eq!(res.yaml.matches("\"*.msftconnecttest.com\"").count(), 1);
    }

    #[test]
    fn writes_client_fingerprint_per_tls_proxy_instead_of_removed_global_key() {
        let parsed = parse_subscription_content(
            "proxies:\n  - {name: A, type: vless, server: 203.0.113.1, port: 443, uuid: u1, tls: true}\n  - {name: B, type: ss, server: 203.0.113.2, port: 443, cipher: aes-128-gcm, password: p}\n  - name: C\n    type: trojan\n    server: 203.0.113.3\n    port: 443\n    password: p\n    client-fingerprint: firefox\n  - name: D\n    type: vmess\n    server: 203.0.113.4\n    port: 443\n    uuid: u4\n    tls: true\n  - name: E\n    type: vmess\n    server: 203.0.113.5\n    port: 80\n    uuid: u5\n    tls: false\n",
        )
        .unwrap();
        let cfg = CustomConfig { client_fingerprint: "safari".into(), ..CustomConfig::default() };
        let yaml = compose_clash_yaml(&cfg, &parsed.proxies, &[]).yaml;
        assert!(!yaml.contains("global-client-fingerprint"));
        let doc: yaml_serde::Value = yaml_serde::from_str(&yaml).unwrap();
        let by_name = |n: &str| {
            doc["proxies"]
                .as_sequence()
                .unwrap()
                .iter()
                .find(|p| p["name"].as_str() == Some(n))
                .unwrap()
        };
        assert_eq!(by_name("A")["client-fingerprint"].as_str(), Some("safari"));
        assert!(by_name("B").get("client-fingerprint").is_none());
        assert_eq!(by_name("C")["client-fingerprint"].as_str(), Some("firefox"));
        assert_eq!(by_name("D")["client-fingerprint"].as_str(), Some("safari"));
        assert!(by_name("E").get("client-fingerprint").is_none());
    }

    #[test]
    fn ipv6_proxy_under_anti_leak_enables_top_ipv6_and_routes_direct_via_direct_v4() {
        let parsed = parse_subscription_content(
            "proxies:\n  - {name: \"US-v6\", type: vless, server: \"2001:db8::1\", port: 443, uuid: u1, tls: true}\n",
        )
        .unwrap();
        let res = compose_clash_yaml(&CustomConfig::default(), &parsed.proxies, &[]);
        assert_eq!(res.proxy_count, 1);
        let doc: yaml_serde::Value = yaml_serde::from_str(&res.yaml).unwrap();
        assert_eq!(doc["ipv6"].as_bool(), Some(true));
        assert_eq!(doc["dns"]["ipv6"].as_bool(), Some(false));
        let proxies = doc["proxies"].as_sequence().unwrap();
        assert!(proxies.iter().any(|p| p["name"].as_str() == Some("DIRECT-V4") && p["ip-version"].as_str() == Some("ipv4")));
        let rules: Vec<&str> = doc["rules"].as_sequence().unwrap().iter().filter_map(yaml_serde::Value::as_str).collect();
        assert!(rules.iter().any(|r| r.contains("WeChat") && r.ends_with(",DIRECT-V4")));
        assert!(rules.contains(&"GEOSITE,CN,DIRECT-V4"));
        assert!(rules.contains(&"IP-CIDR6,fc00::/7,DIRECT,no-resolve"));

        let mixed = parse_subscription_content(
            "proxies:\n  - {name: \"🇭🇰 HK-01\", type: vless, server: 203.0.113.10, port: 443, uuid: u1}\n  - {name: \"🇺🇸 US-01\", type: vless, server: 203.0.113.11, port: 443, uuid: u2}\n",
        )
        .unwrap();
        let mixed_doc: yaml_serde::Value = yaml_serde::from_str(&compose_clash_yaml(&CustomConfig::default(), &mixed.proxies, &[]).yaml).unwrap();
        let ai_group = mixed_doc["proxy-groups"].as_sequence().unwrap().iter().find(|g| g["name"].as_str() == Some(AI_GROUP)).unwrap();
        assert_eq!(ai_group["proxies"][0].as_str(), Some("🇺🇸 US-01"));
    }
}
