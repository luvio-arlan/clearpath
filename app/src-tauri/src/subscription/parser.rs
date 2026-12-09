use super::formats::{parse_clash_yaml_structured, parse_singbox_json, parse_surge_conf};
use super::models::{ParsedProxyPreview, SubscriptionUserInfo};
use super::uri::{decode_base64_lossy, parse_proxy_uri};
use crate::validate;
use std::collections::HashSet;

pub const MAX_PARSED_PROXIES: usize = 2000;

#[derive(Debug, Clone)]
pub struct InternalProxy {
    pub name: String,
    pub protocol: String,
    pub server: String,
    pub port: u16,
    pub flag: String,
    pub city: String,
    pub isp_tag: String,
    pub clash_yaml: String,
}

impl InternalProxy {
    pub fn to_preview(&self, index: usize, existing_hosts: &HashSet<String>) -> ParsedProxyPreview {
        ParsedProxyPreview {
            index,
            name: self.name.clone(),
            protocol: self.protocol.clone(),
            server: self.server.clone(),
            port: self.port,
            flag: self.flag.clone(),
            city: self.city.clone(),
            isp_tag: self.isp_tag.clone(),
            already_in_fleet: existing_hosts.contains(&self.server),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ParsedSubscription {
    pub format: String,
    pub proxies: Vec<InternalProxy>,
    pub group_count: usize,
    pub rule_count: usize,
    pub provider_count: usize,
}

const REGION_HINTS: [(&str, &str, &str); 22] = [
    ("🇭🇰", "香港", "HK"),
    ("🇹🇼", "台湾", "TW"),
    ("🇯🇵", "日本", "JP"),
    ("🇸🇬", "新加坡", "SG"),
    ("🇺🇸", "美国", "US"),
    ("🇰🇷", "韩国", "KR"),
    ("🇬🇧", "英国", "UK"),
    ("🇬🇧", "英国", "GB"),
    ("🇩🇪", "德国", "DE"),
    ("🇫🇷", "法国", "FR"),
    ("🇳🇱", "荷兰", "NL"),
    ("🇨🇦", "加拿大", "CA"),
    ("🇦🇺", "澳大利亚", "AU"),
    ("🇮🇳", "印度", "IN"),
    ("🇹🇷", "土耳其", "TR"),
    ("🇷🇺", "俄罗斯", "RU"),
    ("🇧🇷", "巴西", "BR"),
    ("🇦🇷", "阿根廷", "AR"),
    ("🇲🇾", "马来西亚", "MY"),
    ("🇹🇭", "泰国", "TH"),
    ("🇻🇳", "越南", "VN"),
    ("🇨🇭", "瑞士", "CH"),
];

const CITY_HINTS: [(&str, &str); 14] = [
    ("洛杉矶", "🇺🇸"),
    ("圣何塞", "🇺🇸"),
    ("西雅图", "🇺🇸"),
    ("硅谷", "🇺🇸"),
    ("纽约", "🇺🇸"),
    ("东京", "🇯🇵"),
    ("大阪", "🇯🇵"),
    ("狮城", "🇸🇬"),
    ("台北", "🇹🇼"),
    ("伦敦", "🇬🇧"),
    ("法兰克福", "🇩🇪"),
    ("首尔", "🇰🇷"),
    ("阿姆斯特丹", "🇳🇱"),
    ("多伦多", "🇨🇦"),
];

fn extract_flag_emoji(text: &str) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    for pair in chars.windows(2) {
        if ('\u{1F1E6}'..='\u{1F1FF}').contains(&pair[0])
            && ('\u{1F1E6}'..='\u{1F1FF}').contains(&pair[1])
        {
            return Some(format!("{}{}", pair[0], pair[1]));
        }
    }
    None
}

fn contains_ascii_token(haystack_upper: &str, token: &str) -> bool {
    let bytes = haystack_upper.as_bytes();
    let needle = token.as_bytes();
    if needle.is_empty() || bytes.len() < needle.len() {
        return false;
    }
    for i in 0..=(bytes.len() - needle.len()) {
        if &bytes[i..i + needle.len()] == needle {
            let left_ok = i == 0 || !bytes[i - 1].is_ascii_alphabetic();
            let right_ok =
                i + needle.len() == bytes.len() || !bytes[i + needle.len()].is_ascii_alphabetic();
            if left_ok && right_ok {
                return true;
            }
        }
    }
    false
}

pub fn infer_flag_and_city(name: &str, fallback_host: &str) -> (String, String) {
    let flag = extract_flag_emoji(name)
        .or_else(|| {
            CITY_HINTS
                .iter()
                .find(|(kw, _)| name.contains(*kw))
                .map(|(_, f)| (*f).to_string())
        })
        .or_else(|| {
            let upper = name.to_ascii_uppercase();
            REGION_HINTS
                .iter()
                .find(|(_, cn, code)| name.contains(*cn) || contains_ascii_token(&upper, code))
                .map(|(f, _, _)| (*f).to_string())
        })
        .unwrap_or_else(|| "🌐".to_string());

    let stripped: String = name
        .chars()
        .filter(|c| !('\u{1F1E6}'..='\u{1F1FF}').contains(c))
        .collect();
    let city = validate::label(stripped.trim());
    let final_city = if city.is_empty() {
        validate::label(fallback_host)
    } else {
        city
    };
    (flag, final_city)
}

pub fn protocol_badge(proto: &str) -> String {
    match proto.trim().to_ascii_lowercase().as_str() {
        "vless" => "VLESS".into(),
        "vmess" => "VMess".into(),
        "trojan" => "Trojan".into(),
        "ss" | "shadowsocks" => "SS".into(),
        "ssr" => "SSR".into(),
        "hysteria2" | "hy2" => "Hysteria2".into(),
        "hysteria" => "Hysteria".into(),
        "tuic" => "TUIC".into(),
        "anytls" => "AnyTLS".into(),
        "wireguard" => "WireGuard".into(),
        "socks5" | "socks" => "SOCKS5".into(),
        "http" | "https" => "HTTP".into(),
        other => {
            let clean = validate::label(other);
            if clean.is_empty() {
                "Proxy".into()
            } else {
                clean.to_ascii_uppercase()
            }
        }
    }
}

pub(super) fn build_proxy(
    name: String,
    protocol: String,
    server: String,
    port: u16,
    clash_yaml: String,
) -> Option<InternalProxy> {
    let valid_host = validate::host(&server).ok()?;
    if port == 0 {
        return None;
    }
    let clean_name = validate::label(&name);
    let final_name = if clean_name.is_empty() {
        format!("{valid_host}:{port}")
    } else {
        clean_name
    };
    let (flag, city) = infer_flag_and_city(&final_name, &valid_host);
    let isp_tag = protocol_badge(&protocol);
    Some(InternalProxy {
        name: final_name,
        protocol: protocol.to_ascii_lowercase(),
        server: valid_host,
        port,
        flag,
        city,
        isp_tag,
        clash_yaml,
    })
}

pub fn parse_subscription_userinfo(header: &str) -> Option<SubscriptionUserInfo> {
    let mut info = SubscriptionUserInfo::default();
    let mut any = false;
    for part in header.split(';') {
        let Some((k, v)) = part.trim().split_once('=') else {
            continue;
        };
        let key = k.trim().to_ascii_lowercase();
        let val = v.trim();
        match key.as_str() {
            "upload" => {
                if let Ok(n) = val.parse::<u64>() {
                    info.upload = n;
                    any = true;
                }
            }
            "download" => {
                if let Ok(n) = val.parse::<u64>() {
                    info.download = n;
                    any = true;
                }
            }
            "total" => {
                if let Ok(n) = val.parse::<u64>() {
                    info.total = n;
                    any = true;
                }
            }
            "expire" => {
                if let Ok(n) = val.parse::<i64>() {
                    if n > 0 {
                        info.expire = Some(n);
                    }
                    any = true;
                }
            }
            _ => {}
        }
    }
    any.then_some(info)
}

fn unquote_yaml_scalar(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix('"') {
        if let Some(inner) = rest.strip_suffix('"') {
            return inner.replace("\\\"", "\"").replace("\\\\", "\\");
        }
    }
    if let Some(rest) = trimmed.strip_prefix('\'') {
        if let Some(inner) = rest.strip_suffix('\'') {
            return inner.replace("''", "'");
        }
    }
    let end = trimmed.find(" #").unwrap_or(trimmed.len());
    trimmed[..end].trim().to_string()
}

fn split_flow_entries(inner: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut depth_brace = 0usize;
    let mut depth_bracket = 0usize;
    let mut quote: Option<char> = None;
    let mut escaped = false;
    let mut start = 0usize;
    for (idx, ch) in inner.char_indices() {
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
                parts.push(&inner[start..idx]);
                start = idx + 1;
            }
            _ => {}
        }
    }
    if start < inner.len() {
        parts.push(&inner[start..]);
    }
    parts
}

fn parse_clash_flow_proxy(item: &str) -> Option<InternalProxy> {
    let trimmed = item.trim();
    let body = trimmed.strip_prefix('{')?.strip_suffix('}')?;
    let mut name = None;
    let mut proto = None;
    let mut server = None;
    let mut port = None;
    for pair in split_flow_entries(body) {
        let Some((raw_k, raw_v)) = pair.split_once(':') else {
            continue;
        };
        let k = unquote_yaml_scalar(raw_k).to_ascii_lowercase();
        let v = unquote_yaml_scalar(raw_v);
        match k.as_str() {
            "name" => name = Some(v),
            "type" => proto = Some(v),
            "server" => server = Some(v),
            "port" => port = v.parse::<u16>().ok(),
            _ => {}
        }
    }
    build_proxy(
        name.unwrap_or_default(),
        proto?,
        server?,
        port?,
        format!("  - {trimmed}"),
    )
}

fn parse_clash_block_proxy(lines: &[String], dash_indent: usize) -> Option<InternalProxy> {
    let mut name = None;
    let mut proto = None;
    let mut server = None;
    let mut port = None;
    let mut normalized = Vec::with_capacity(lines.len());
    let mut child_base: Option<usize> = None;

    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = line.len() - line.trim_start_matches(' ').len();
        if idx == 0 {
            let after_dash = trimmed.strip_prefix('-').map(str::trim_start).unwrap_or("");
            normalized.push(format!("  - {after_dash}"));
            if let Some((k, v)) = after_dash.split_once(':') {
                assign_proxy_field(k, v, &mut name, &mut proto, &mut server, &mut port);
            }
        } else {
            let base = *child_base.get_or_insert(indent.max(dash_indent + 2));
            let rel = indent.saturating_sub(base);
            normalized.push(format!("{}{}", " ".repeat(4 + rel), trimmed));
            if indent <= base {
                if let Some((k, v)) = trimmed.split_once(':') {
                    assign_proxy_field(k, v, &mut name, &mut proto, &mut server, &mut port);
                }
            }
        }
    }
    build_proxy(
        name.unwrap_or_default(),
        proto?,
        server?,
        port?,
        normalized.join("\n"),
    )
}

fn assign_proxy_field(
    raw_k: &str,
    raw_v: &str,
    name: &mut Option<String>,
    proto: &mut Option<String>,
    server: &mut Option<String>,
    port: &mut Option<u16>,
) {
    let k = unquote_yaml_scalar(raw_k).to_ascii_lowercase();
    let v = unquote_yaml_scalar(raw_v);
    match k.as_str() {
        "name" => *name = Some(v),
        "type" => *proto = Some(v),
        "server" => *server = Some(v),
        "port" => *port = v.parse::<u16>().ok(),
        _ => {}
    }
}

fn parse_clash_yaml(content: &str) -> Option<ParsedSubscription> {
    if let Some(parsed) = parse_clash_yaml_structured(content) {
        return Some(parsed);
    }
    let mut section: Option<&str> = None;
    let mut proxies = Vec::new();
    let mut group_count = 0usize;
    let mut rule_count = 0usize;
    let mut current_block: Vec<String> = Vec::new();
    let mut current_dash_indent = 0usize;
    let mut saw_proxies_header = false;

    let flush_block = |block: &mut Vec<String>, dash_indent: usize, out: &mut Vec<InternalProxy>| {
        if block.is_empty() || out.len() >= MAX_PARSED_PROXIES {
            block.clear();
            return;
        }
        let first_trimmed = block[0].trim();
        let after_dash = first_trimmed.strip_prefix('-').map(str::trim).unwrap_or("");
        let parsed = if after_dash.starts_with('{') && after_dash.ends_with('}') && block.len() == 1
        {
            parse_clash_flow_proxy(after_dash)
        } else {
            parse_clash_block_proxy(block, dash_indent)
        };
        if let Some(p) = parsed {
            out.push(p);
        }
        block.clear();
    };

    for raw_line in content.lines() {
        let line = raw_line.trim_end_matches('\r');
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = line.len() - line.trim_start_matches(' ').len();
        if indent == 0 && !trimmed.starts_with('-') {
            flush_block(&mut current_block, current_dash_indent, &mut proxies);
            let key = trimmed.split(':').next().unwrap_or("").trim();
            section = match key {
                "proxies" => {
                    saw_proxies_header = true;
                    Some("proxies")
                }
                "proxy-groups" => Some("proxy-groups"),
                "rules" => Some("rules"),
                _ => None,
            };
            continue;
        }

        match section {
            Some("proxies") => {
                let is_item_start = trimmed.starts_with("- ")
                    || trimmed == "-"
                    || trimmed.starts_with("-{");
                if is_item_start
                    && (current_block.is_empty() || indent <= current_dash_indent)
                {
                    flush_block(&mut current_block, current_dash_indent, &mut proxies);
                    current_dash_indent = indent;
                    current_block.push(line.to_string());
                } else if !current_block.is_empty() {
                    current_block.push(line.to_string());
                }
            }
            Some("proxy-groups")
                if trimmed.starts_with("- ")
                    && (trimmed.contains("name:") || trimmed.starts_with("- {")) =>
            {
                group_count += 1;
            }
            Some("rules") if trimmed.starts_with("- ") => {
                rule_count += 1;
            }
            _ => {}
        }
    }
    flush_block(&mut current_block, current_dash_indent, &mut proxies);

    if !saw_proxies_header && proxies.is_empty() {
        return None;
    }
    Some(ParsedSubscription {
        format: "clash".to_string(),
        proxies,
        group_count,
        rule_count,
        provider_count: 0,
    })
}

fn parse_uri_list(content: &str) -> Option<ParsedSubscription> {
    let mut proxies = Vec::new();
    for line in content.lines() {
        if proxies.len() >= MAX_PARSED_PROXIES {
            break;
        }
        if let Some(p) = parse_proxy_uri(line) {
            if let Some(built) = build_proxy(p.name, p.protocol, p.server, p.port, p.clash_yaml) {
                proxies.push(built);
            }
        }
    }
    (!proxies.is_empty()).then_some(ParsedSubscription {
        format: "uri".to_string(),
        proxies,
        group_count: 0,
        rule_count: 0,
        provider_count: 0,
    })
}

pub fn parse_subscription_content(raw: &str) -> Result<ParsedSubscription, String> {
    parse_raw(raw).map(drop_info_nodes)
}

const INFO_MARKERS: [&str; 14] = [
    "剩余流量", "套餐到期", "到期时间", "过期时间", "下次重置", "重置剩余", "官网", "网址",
    "tg群", "qq群", "expire", "traffic:", "remaining", "到期：",
];

/// Providers publish quota / expiry / website as fake proxies; they are labels, never routes.
pub fn is_info_node(name: &str) -> bool {
    let lower = name.to_lowercase();
    INFO_MARKERS.iter().any(|m| lower.contains(m))
}

fn drop_info_nodes(mut parsed: ParsedSubscription) -> ParsedSubscription {
    if parsed.proxies.iter().any(|p| !is_info_node(&p.name)) {
        parsed.proxies.retain(|p| !is_info_node(&p.name));
    }
    parsed
}

/// Chinese region label for a flag emoji (picker section titles).
pub fn region_label(flag: &str) -> &'static str {
    REGION_HINTS.iter().find(|(f, _, _)| *f == flag).map_or("其他地区", |(_, cn, _)| cn)
}

fn parse_raw(raw: &str) -> Result<ParsedSubscription, String> {
    let cleaned = raw.trim_start_matches('\u{feff}').trim();
    if cleaned.is_empty() {
        return Err("订阅或配置内容为空".to_string());
    }

    if cleaned.starts_with('{') {
        if let Some(parsed) = parse_singbox_json(cleaned) {
            if !parsed.proxies.is_empty() {
                return Ok(parsed);
            }
        }
    }
    if let Some(parsed) = parse_clash_yaml(cleaned) {
        if !parsed.proxies.is_empty() || parsed.provider_count > 0 {
            return Ok(parsed);
        }
    }
    if let Some(parsed) = parse_surge_conf(cleaned) {
        if !parsed.proxies.is_empty() {
            return Ok(parsed);
        }
    }
    if let Some(parsed) = parse_uri_list(cleaned) {
        return Ok(parsed);
    }
    if let Some(decoded) = decode_base64_lossy(cleaned) {
        let trimmed_dec = decoded.trim_start_matches('\u{feff}').trim();
        if trimmed_dec.starts_with('{') {
            if let Some(parsed) = parse_singbox_json(trimmed_dec) {
                if !parsed.proxies.is_empty() {
                    return Ok(parsed);
                }
            }
        }
        if let Some(parsed) = parse_clash_yaml(trimmed_dec) {
            if !parsed.proxies.is_empty() || parsed.provider_count > 0 {
                return Ok(parsed);
            }
        }
        if let Some(parsed) = parse_uri_list(trimmed_dec) {
            return Ok(parsed);
        }
    }
    Err("未能识别有效节点：支持 Clash/Mihomo YAML、Sing-box JSON、Surge 配置及 V2Ray/VLESS/Trojan/SS/Hysteria2 订阅链接".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_info_entries_are_dropped_but_never_empty_the_list() {
        let raw = "proxies:\n  - {name: \"剩余流量：120 GB\", type: ss, server: 203.0.113.1, port: 1, cipher: aes-128-gcm, password: p}\n  - {name: \"套餐到期：2027-01-01\", type: ss, server: 203.0.113.1, port: 1, cipher: aes-128-gcm, password: p}\n  - {name: \"🇯🇵 东京 01\", type: ss, server: 203.0.113.2, port: 443, cipher: aes-128-gcm, password: p}\n";
        let parsed = parse_subscription_content(raw).unwrap();
        assert_eq!(parsed.proxies.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), ["🇯🇵 东京 01"]);
        let only_info = "proxies:\n  - {name: \"Expire: 2027-01-01\", type: ss, server: 203.0.113.1, port: 1, cipher: aes-128-gcm, password: p}\n";
        assert_eq!(parse_subscription_content(only_info).unwrap().proxies.len(), 1);
        assert!(!is_info_node("🇺🇸 洛杉矶 IPLC") && is_info_node("官网 example.com"));
        assert_eq!((region_label("🇯🇵"), region_label("🌐")), ("日本", "其他地区"));
    }

    #[test]
    fn parses_clash_block_and_flow_yaml() {
        let yaml = r#"
port: 7890
proxies:
  - {name: "🇺🇸 Los Angeles 01", type: vless, server: 203.0.113.10, port: 443, uuid: "abc"}
  - name: "日本东京 02"
    type: trojan
    server: jp.example.com
    port: 8443
    password: secret
proxy-groups:
  - name: PROXY
    type: select
rules:
  - DOMAIN-SUFFIX,cn,DIRECT
  - MATCH,PROXY
"#;
        let parsed = parse_subscription_content(yaml).unwrap();
        assert_eq!(parsed.format, "clash");
        assert_eq!(parsed.proxies.len(), 2);
        assert_eq!(parsed.group_count, 1);
        assert_eq!(parsed.rule_count, 2);
        assert_eq!(parsed.proxies[0].flag, "🇺🇸");
        assert_eq!(parsed.proxies[0].server, "203.0.113.10");
        assert_eq!(parsed.proxies[1].flag, "🇯🇵");
        assert_eq!(parsed.proxies[1].port, 8443);
    }

    #[test]
    fn parses_singbox_surge_and_base64_uris() {
        let sb = r#"{
          "outbounds": [
            {"type": "selector", "tag": "proxy"},
            {"type": "vless", "tag": "SG-01", "server": "198.51.100.7", "server_port": 443, "uuid": "u1", "tls": {"enabled": true, "server_name": "a.com"}},
            {"type": "direct", "tag": "direct"}
          ],
          "route": {"rules": [{"geosite": "cn"}]}
        }"#;
        let p_sb = parse_subscription_content(sb).unwrap();
        assert_eq!(p_sb.format, "singbox");
        assert_eq!(p_sb.proxies.len(), 1);
        assert_eq!(p_sb.proxies[0].flag, "🇸🇬");
        assert_eq!(p_sb.rule_count, 1);

        let surge = "[Proxy]\nHK-01 = trojan, hk.example.com, 443, password=pw, sni=hk.example.com\n[Rule]\nFINAL,PROXY\n";
        let p_surge = parse_subscription_content(surge).unwrap();
        assert_eq!(p_surge.format, "surge");
        assert_eq!(p_surge.proxies.len(), 1);
        assert_eq!(p_surge.proxies[0].flag, "🇭🇰");

        // Base64 of "trojan://pw@203.0.113.20:443#US-Node\n"
        let b64 = "dHJvamFuOi8vcHdAMjAzLjAuMTEzLjIwOjQ0MyNVUy1Ob2RlCg==";
        let p_uri = parse_subscription_content(b64).unwrap();
        assert_eq!(p_uri.format, "uri");
        assert_eq!(p_uri.proxies.len(), 1);
        assert_eq!(p_uri.proxies[0].flag, "🇺🇸");
    }

    #[test]
    fn parses_subscription_userinfo_header() {
        let info = parse_subscription_userinfo(
            "upload=1048576; download=2097152; total=10737418240; expire=1799999999",
        )
        .unwrap();
        assert_eq!(info.upload, 1_048_576);
        assert_eq!(info.download, 2_097_152);
        assert_eq!(info.total, 10_737_418_240);
        assert_eq!(info.expire, Some(1_799_999_999));
    }
}
