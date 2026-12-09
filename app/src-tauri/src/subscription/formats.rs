use super::parser::{build_proxy, ParsedSubscription, MAX_PARSED_PROXIES};
use serde_json::{Map, Value};

pub(super) fn parse_singbox_json(content: &str) -> Option<ParsedSubscription> {
    let root: Value = serde_json::from_str(content).ok()?;
    let outbounds = root.get("outbounds")?.as_array()?;
    let mut proxies = Vec::new();
    let mut group_count = 0usize;

    for ob in outbounds {
        if proxies.len() >= MAX_PARSED_PROXIES {
            break;
        }
        let kind = ob
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if matches!(kind.as_str(), "selector" | "urltest") {
            group_count += 1;
            continue;
        }
        if matches!(kind.as_str(), "" | "direct" | "block" | "dns") {
            continue;
        }
        let Some(server) = ob.get("server").and_then(|v| v.as_str()) else {
            continue;
        };
        let Some(port) = ob
            .get("server_port")
            .and_then(|v| v.as_u64())
            .and_then(|p| u16::try_from(p).ok())
        else {
            continue;
        };
        let name = ob
            .get("tag")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let clash_type = match kind.as_str() {
            "shadowsocks" => "ss",
            "socks" => "socks5",
            other => other,
        };
        let mut map = Map::new();
        map.insert("name".into(), Value::String(name.clone()));
        map.insert("type".into(), Value::String(clash_type.into()));
        map.insert("server".into(), Value::String(server.into()));
        map.insert("port".into(), Value::Number(port.into()));
        for (src, dst) in [
            ("uuid", "uuid"),
            ("password", "password"),
            ("method", "cipher"),
            ("flow", "flow"),
            ("username", "username"),
        ] {
            if let Some(val) = ob.get(src).and_then(|v| v.as_str()) {
                if !val.is_empty() {
                    map.insert(dst.into(), Value::String(val.to_string()));
                }
            }
        }
        if let Some(tls) = ob.get("tls").and_then(|v| v.as_object()) {
            if tls.get("enabled").and_then(|v| v.as_bool()) == Some(true) {
                map.insert("tls".into(), Value::Bool(true));
            }
            if let Some(sni) = tls.get("server_name").and_then(|v| v.as_str()) {
                let sni_key = if matches!(clash_type, "trojan" | "hysteria2" | "tuic") {
                    "sni"
                } else {
                    "servername"
                };
                map.insert(sni_key.into(), Value::String(sni.to_string()));
            }
            if let Some(reality) = tls.get("reality").and_then(|v| v.as_object()) {
                if reality.get("enabled").and_then(|v| v.as_bool()) == Some(true) {
                    let mut ro = Map::new();
                    if let Some(pk) = reality.get("public_key").and_then(|v| v.as_str()) {
                        ro.insert("public-key".into(), Value::String(pk.to_string()));
                    }
                    if let Some(sid) = reality.get("short_id").and_then(|v| v.as_str()) {
                        ro.insert("short-id".into(), Value::String(sid.to_string()));
                    }
                    if !ro.is_empty() {
                        map.insert("reality-opts".into(), Value::Object(ro));
                    }
                }
            }
        }
        let Ok(json) = serde_json::to_string(&map) else {
            continue;
        };
        if let Some(proxy) = build_proxy(
            name,
            clash_type.into(),
            server.into(),
            port,
            format!("  - {json}"),
        ) {
            proxies.push(proxy);
        }
    }

    let rule_count = root
        .get("route")
        .and_then(|r| r.get("rules"))
        .and_then(|r| r.as_array())
        .map_or(0, Vec::len);
    Some(ParsedSubscription {
        format: "singbox".to_string(),
        proxies,
        group_count,
        rule_count,
        provider_count: 0,
    })
}

pub(super) fn parse_surge_conf(content: &str) -> Option<ParsedSubscription> {
    let mut in_proxy = false;
    let mut in_group = false;
    let mut in_rule = false;
    let mut saw_proxy_section = false;
    let mut proxies = Vec::new();
    let mut group_count = 0usize;
    let mut rule_count = 0usize;

    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with("//") {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            let sec = line.to_ascii_lowercase();
            in_proxy = sec == "[proxy]";
            in_group = sec == "[proxy group]";
            in_rule = sec == "[rule]";
            if in_proxy {
                saw_proxy_section = true;
            }
            continue;
        }
        if in_group {
            if line.contains('=') {
                group_count += 1;
            }
            continue;
        }
        if in_rule {
            rule_count += 1;
            continue;
        }
        if !in_proxy || proxies.len() >= MAX_PARSED_PROXIES {
            continue;
        }
        let Some((raw_name, rhs)) = line.split_once('=') else {
            continue;
        };
        let fields: Vec<&str> = rhs.split(',').map(str::trim).collect();
        if fields.len() < 3 {
            continue;
        }
        let proto = fields[0].to_ascii_lowercase();
        if matches!(proto.as_str(), "direct" | "reject" | "reject-tinygif") {
            continue;
        }
        let server = fields[1];
        let Ok(port) = fields[2].parse::<u16>() else {
            continue;
        };
        let mut map = Map::new();
        map.insert("name".into(), Value::String(raw_name.trim().to_string()));
        map.insert("type".into(), Value::String(proto.clone()));
        map.insert("server".into(), Value::String(server.to_string()));
        map.insert("port".into(), Value::Number(port.into()));
        for kv in &fields[3..] {
            if let Some((k, v)) = kv.split_once('=') {
                let key = k.trim().to_ascii_lowercase();
                let val = v.trim().trim_matches('"');
                match key.as_str() {
                    "encrypt-method" => {
                        map.insert("cipher".into(), Value::String(val.to_string()));
                    }
                    "password" => {
                        map.insert("password".into(), Value::String(val.to_string()));
                    }
                    "username" => {
                        map.insert("username".into(), Value::String(val.to_string()));
                    }
                    "sni" => {
                        map.insert("sni".into(), Value::String(val.to_string()));
                    }
                    "tls" if val.eq_ignore_ascii_case("true") => {
                        map.insert("tls".into(), Value::Bool(true));
                    }
                    _ => {}
                }
            }
        }
        if let Ok(json) = serde_json::to_string(&map) {
            if let Some(p) = build_proxy(
                raw_name.trim().into(),
                proto,
                server.into(),
                port,
                format!("  - {json}"),
            ) {
                proxies.push(p);
            }
        }
    }

    saw_proxy_section.then_some(ParsedSubscription {
        format: "surge".to_string(),
        proxies,
        group_count,
        rule_count,
        provider_count: 0,
    })
}

pub(super) fn parse_clash_yaml_structured(content: &str) -> Option<ParsedSubscription> {
    let root: serde_yaml::Value = serde_yaml::from_str(content).ok()?;
    let map = root.as_mapping()?;
    let has_proxies = map.get("proxies").is_some();
    let providers = map
        .get("proxy-providers")
        .and_then(serde_yaml::Value::as_mapping)
        .map_or(0, serde_yaml::Mapping::len);
    let group_count = map
        .get("proxy-groups")
        .and_then(serde_yaml::Value::as_sequence)
        .map_or(0, Vec::len);
    let rule_count = map
        .get("rules")
        .and_then(serde_yaml::Value::as_sequence)
        .map_or(0, Vec::len);
    if !has_proxies && providers == 0 {
        return None;
    }
    let mut proxies = Vec::new();
    if let Some(items) = map.get("proxies").and_then(serde_yaml::Value::as_sequence) {
        for item in items.iter().take(MAX_PARSED_PROXIES) {
            let Some(pm) = item.as_mapping() else { continue };
            let name = pm.get("name").and_then(serde_yaml::Value::as_str).unwrap_or_default().to_string();
            let Some(proto) = pm.get("type").and_then(serde_yaml::Value::as_str) else { continue };
            let Some(server) = pm.get("server").and_then(serde_yaml::Value::as_str) else { continue };
            let Some(port) = pm
                .get("port")
                .and_then(|v| v.as_u64().or_else(|| v.as_str()?.trim().parse().ok()))
                .and_then(|p| u16::try_from(p).ok())
            else {
                continue;
            };
            let Ok(json) = serde_json::to_string(item) else { continue };
            if let Some(built) = build_proxy(name, proto.to_string(), server.to_string(), port, format!("  - {json}")) {
                proxies.push(built);
            }
        }
    }
    if proxies.is_empty() && providers == 0 {
        return None;
    }
    Some(ParsedSubscription {
        format: "clash".to_string(),
        proxies,
        group_count,
        rule_count,
        provider_count: providers,
    })
}
