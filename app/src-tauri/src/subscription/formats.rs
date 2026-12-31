use super::parser::{build_proxy, ParsedSubscription, LEGACY_LIMIT};
use serde_json::{Map, Value};

pub(super) fn parse_singbox_json(content: &str, limit: usize) -> Option<ParsedSubscription> {
    let root: Value = serde_json::from_str(content).ok()?;
    let outbounds = root.get("outbounds")?.as_array()?;
    let mut proxies = Vec::new();
    let mut group_count = 0usize;

    for ob in outbounds {
        if proxies.len() >= limit {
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
        apply_singbox_extras(ob, clash_type, &mut map);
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

fn put_str(map: &mut Map<String, Value>, key: &str, val: Option<&Value>) {
    if let Some(v) = val.and_then(Value::as_str).filter(|v| !v.is_empty()) {
        map.insert(key.into(), Value::String(v.into()));
    }
}

/// Sing-box 与 Mihomo 字段名不同：补齐传输层、uTLS、QUIC 系参数，否则节点能导入却连不上。
fn apply_singbox_extras(ob: &Value, clash_type: &str, map: &mut Map<String, Value>) {
    map.insert("udp".into(), Value::Bool(ob.get("network").and_then(Value::as_str) != Some("tcp")));
    if clash_type == "vmess" {
        let cipher = ob.get("security").and_then(Value::as_str).filter(|v| !v.is_empty()).unwrap_or("auto");
        map.insert("cipher".into(), Value::String(cipher.into()));
        map.insert("alterId".into(), Value::from(ob.get("alter_id").and_then(Value::as_u64).unwrap_or(0)));
    }
    if let Some(tls) = ob.get("tls").filter(|t| t.get("enabled").and_then(Value::as_bool) == Some(true)) {
        if tls.get("insecure").and_then(Value::as_bool) == Some(true) {
            map.insert("skip-cert-verify".into(), Value::Bool(true));
        }
        if let Some(alpn) = tls.get("alpn").filter(|a| a.is_array()) {
            map.insert("alpn".into(), alpn.clone());
        }
        if let Some(utls) = tls.get("utls").filter(|u| u.get("enabled").and_then(Value::as_bool) == Some(true)) {
            let fp = utls.get("fingerprint").and_then(Value::as_str).filter(|v| !v.is_empty()).unwrap_or("chrome");
            map.insert("client-fingerprint".into(), Value::String(fp.into()));
        }
    }
    if let Some(tr) = ob.get("transport") {
        let kind = tr.get("type").and_then(Value::as_str).unwrap_or("");
        let path = tr.get("path").cloned();
        match kind {
            "ws" | "httpupgrade" => {
                let mut ws = Map::new();
                put_str(&mut ws, "path", path.as_ref());
                let host = tr.get("headers").and_then(|h| h.get("Host")).or_else(|| tr.get("host"));
                if let Some(h) = host.and_then(Value::as_str).filter(|h| !h.is_empty()) {
                    ws.insert("headers".into(), serde_json::json!({ "Host": h }));
                }
                if kind == "httpupgrade" {
                    ws.insert("v2ray-http-upgrade".into(), Value::Bool(true));
                }
                map.insert("network".into(), Value::String("ws".into()));
                map.insert("ws-opts".into(), Value::Object(ws));
            }
            "grpc" => {
                let mut grpc = Map::new();
                put_str(&mut grpc, "grpc-service-name", tr.get("service_name"));
                map.insert("network".into(), Value::String("grpc".into()));
                map.insert("grpc-opts".into(), Value::Object(grpc));
            }
            "http" => {
                let mut h2 = Map::new();
                put_str(&mut h2, "path", path.as_ref());
                if let Some(hosts) = tr.get("host").filter(|h| h.is_array()) {
                    h2.insert("host".into(), hosts.clone());
                }
                map.insert("network".into(), Value::String("h2".into()));
                map.insert("h2-opts".into(), Value::Object(h2));
            }
            _ => {}
        }
    }
    for (src, dst) in [("up_mbps", "up"), ("down_mbps", "down")] {
        if let Some(n) = ob.get(src).and_then(Value::as_u64) {
            map.insert(dst.into(), Value::String(n.to_string()));
        }
    }
    match clash_type {
        "hysteria2" => {
            if let Some(obfs) = ob.get("obfs") {
                put_str(map, "obfs", obfs.get("type"));
                put_str(map, "obfs-password", obfs.get("password"));
            }
        }
        "hysteria" => {
            put_str(map, "auth-str", ob.get("auth_str"));
            put_str(map, "obfs", ob.get("obfs"));
        }
        "tuic" => {
            put_str(map, "congestion-controller", ob.get("congestion_control"));
            put_str(map, "udp-relay-mode", ob.get("udp_relay_mode"));
        }
        "wireguard" => {
            put_str(map, "private-key", ob.get("private_key"));
            put_str(map, "public-key", ob.get("peer_public_key"));
            put_str(map, "pre-shared-key", ob.get("pre_shared_key"));
            for addr in ob.get("local_address").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
                let ip = addr.split('/').next().unwrap_or(addr);
                let key = if ip.contains(':') { "ipv6" } else { "ip" };
                map.entry(key).or_insert_with(|| Value::String(ip.into()));
            }
        }
        _ => {}
    }
}

pub(super) fn parse_surge_conf(content: &str, limit: usize) -> Option<ParsedSubscription> {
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
        if !in_proxy || proxies.len() >= limit {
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

pub(super) fn parse_clash_yaml_structured(content: &str, limit: usize) -> Option<ParsedSubscription> {
    let root: yaml_serde::Value = yaml_serde::from_str(content).ok()?;
    let map = root.as_mapping()?;
    let has_proxies = map.get("proxies").is_some();
    let providers = map
        .get("proxy-providers")
        .and_then(yaml_serde::Value::as_mapping)
        .map_or(0, yaml_serde::Mapping::len);
    let group_count = map
        .get("proxy-groups")
        .and_then(yaml_serde::Value::as_sequence)
        .map_or(0, Vec::len);
    let rule_count = map
        .get("rules")
        .and_then(yaml_serde::Value::as_sequence)
        .map_or(0, Vec::len);
    if !has_proxies && providers == 0 {
        return None;
    }
    let mut proxies = Vec::new();
    if let Some(items) = map.get("proxies").and_then(yaml_serde::Value::as_sequence) {
        // Older backups counted only the first 2,000 YAML array entries, including
        // malformed rows. For new imports the budget counts actual parsed nodes.
        let rows = if limit == LEGACY_LIMIT { LEGACY_LIMIT } else { items.len() };
        for item in items.iter().take(rows) {
            if proxies.len() >= limit {
                break;
            }
            let Some(pm) = item.as_mapping() else { continue };
            let name = pm.get("name").and_then(yaml_serde::Value::as_str).unwrap_or_default().to_string();
            let Some(proto) = pm.get("type").and_then(yaml_serde::Value::as_str) else { continue };
            let Some(server) = pm.get("server").and_then(yaml_serde::Value::as_str) else { continue };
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn singbox_outbounds_keep_transport_utls_and_quic_params() {
        let sb = r#"{"outbounds": [
          {"type": "vmess", "tag": "VM", "server": "198.51.100.1", "server_port": 443, "uuid": "u", "security": "aes-128-gcm",
           "tls": {"enabled": true, "server_name": "v.example.com", "insecure": true, "utls": {"enabled": true, "fingerprint": "firefox"}},
           "transport": {"type": "ws", "path": "/ray", "headers": {"Host": "v.example.com"}}},
          {"type": "vless", "tag": "GR", "server": "198.51.100.2", "server_port": 443, "uuid": "u", "transport": {"type": "grpc", "service_name": "svc"}},
          {"type": "hysteria2", "tag": "H2", "server": "198.51.100.3", "server_port": 443, "password": "p", "up_mbps": 40, "obfs": {"type": "salamander", "password": "o"}},
          {"type": "tuic", "tag": "TU", "server": "198.51.100.4", "server_port": 443, "uuid": "u", "password": "p", "congestion_control": "bbr"}
        ]}"#;
        let p = parse_singbox_json(sb, 10).unwrap();
        let yaml: Vec<&str> = p.proxies.iter().map(|x| x.clash_yaml.as_str()).collect();
        for want in ["\"cipher\":\"aes-128-gcm\"", "\"alterId\":0", "\"client-fingerprint\":\"firefox\"", "\"skip-cert-verify\":true", "\"path\":\"/ray\"", "\"udp\":true"] {
            assert!(yaml[0].contains(want), "{want} in {}", yaml[0]);
        }
        assert!(yaml[1].contains("\"grpc-service-name\":\"svc\""));
        for want in ["\"obfs\":\"salamander\"", "\"obfs-password\":\"o\"", "\"up\":\"40\""] {
            assert!(yaml[2].contains(want), "{want}");
        }
        assert!(yaml[3].contains("\"congestion-controller\":\"bbr\""));
    }
}
