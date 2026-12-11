use crate::validate;
use serde_json::{Map, Value};
use std::collections::HashMap;

pub struct ParsedUriProxy {
    pub name: String,
    pub protocol: String,
    pub server: String,
    pub port: u16,
    pub clash_yaml: String,
}

pub fn decode_base64_lossy(input: &str) -> Option<String> {
    let bytes = decode_base64_bytes(input)?;
    String::from_utf8(bytes).ok()
}

pub fn decode_base64_bytes(input: &str) -> Option<Vec<u8>> {
    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if clean.is_empty() || clean.len() % 4 == 1 {
        return None;
    }
    let mut out = Vec::with_capacity((clean.len() * 3) / 4);
    let mut buf = 0u32;
    let mut bits = 0u8;
    for b in clean {
        if b == b'=' {
            break;
        }
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => return None,
        };
        buf = (buf << 6) | u32::from(val);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Some(out)
}

pub fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn parse_query_map(url: &reqwest::Url) -> HashMap<String, String> {
    url.query_pairs()
        .map(|(k, v)| (k.to_ascii_lowercase(), v.into_owned()))
        .collect()
}

fn clean_name(raw: Option<&str>, server: &str, port: u16) -> String {
    let decoded = raw
        .map(percent_decode)
        .map(|s| validate::label(&s))
        .filter(|s| !s.is_empty());
    decoded.unwrap_or_else(|| format!("{server}:{port}"))
}

fn insert_str(map: &mut Map<String, Value>, key: &str, val: &str) {
    let trimmed = val.trim();
    if !trimmed.is_empty() {
        map.insert(key.to_string(), Value::String(trimmed.to_string()));
    }
}

fn render_clash_map(map: &Map<String, Value>) -> Option<String> {
    let json = serde_json::to_string(map).ok()?;
    Some(format!("  - {json}"))
}

fn apply_common_tls_params(map: &mut Map<String, Value>, q: &HashMap<String, String>) {
    if q.get("allowinsecure")
        .or_else(|| q.get("insecure"))
        .is_some_and(|v| matches!(v.as_str(), "1" | "true" | "yes"))
    {
        map.insert("skip-cert-verify".into(), Value::Bool(true));
    }
    if let Some(alpn) = q.get("alpn").filter(|s| !s.trim().is_empty()) {
        let list: Vec<Value> = alpn
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| Value::String(s.to_string()))
            .collect();
        if !list.is_empty() {
            map.insert("alpn".into(), Value::Array(list));
        }
    }
}

fn apply_transport(map: &mut Map<String, Value>, q: &HashMap<String, String>) {
    let net = q
        .get("type")
        .or_else(|| q.get("net"))
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_else(|| "tcp".to_string());
    if net != "tcp" && !net.is_empty() {
        let mapped = if net == "httpupgrade" { "ws" } else { net.as_str() };
        insert_str(map, "network", mapped);
    }
    if net == "ws" || net == "httpupgrade" {
        let mut ws = Map::new();
        if let Some(p) = q.get("path").filter(|s| !s.is_empty()) {
            ws.insert("path".into(), Value::String(p.clone()));
        }
        if let Some(h) = q.get("host").filter(|s| !s.is_empty()) {
            let mut headers = Map::new();
            headers.insert("Host".into(), Value::String(h.clone()));
            ws.insert("headers".into(), Value::Object(headers));
        }
        if net == "httpupgrade" {
            ws.insert("v2ray-http-upgrade".into(), Value::Bool(true));
        }
        if !ws.is_empty() {
            map.insert("ws-opts".into(), Value::Object(ws));
        }
    } else if net == "grpc" {
        if let Some(svc) = q
            .get("servicename")
            .or_else(|| q.get("path"))
            .filter(|s| !s.is_empty())
        {
            let mut grpc = Map::new();
            grpc.insert("grpc-service-name".into(), Value::String(svc.clone()));
            map.insert("grpc-opts".into(), Value::Object(grpc));
        }
    }
}

fn parse_vless(line: &str) -> Option<ParsedUriProxy> {
    let url = reqwest::Url::parse(line).ok()?;
    let server = validate::host(url.host_str()?).ok()?;
    let port = url.port()?;
    let uuid = percent_decode(url.username());
    if uuid.is_empty() {
        return None;
    }
    let name = clean_name(url.fragment(), &server, port);
    let q = parse_query_map(&url);
    let mut map = Map::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String("vless".into()));
    map.insert("server".into(), Value::String(server.clone()));
    map.insert("port".into(), Value::Number(port.into()));
    map.insert("uuid".into(), Value::String(uuid));
    map.insert("udp".into(), Value::Bool(true));

    let sec = q.get("security").map(String::as_str).unwrap_or("");
    if matches!(sec, "tls" | "reality") {
        map.insert("tls".into(), Value::Bool(true));
    }
    if let Some(sni) = q.get("sni") {
        insert_str(&mut map, "servername", sni);
    }
    if let Some(fp) = q.get("fp") {
        insert_str(&mut map, "client-fingerprint", fp);
    }
    if let Some(flow) = q.get("flow") {
        insert_str(&mut map, "flow", flow);
    }
    if sec == "reality" {
        let mut reality = Map::new();
        if let Some(pbk) = q.get("pbk") {
            insert_str(&mut reality, "public-key", pbk);
        }
        if let Some(sid) = q.get("sid") {
            insert_str(&mut reality, "short-id", sid);
        }
        if !reality.is_empty() {
            map.insert("reality-opts".into(), Value::Object(reality));
        }
    }
    apply_common_tls_params(&mut map, &q);
    apply_transport(&mut map, &q);
    Some(ParsedUriProxy {
        name,
        protocol: "vless".into(),
        server,
        port,
        clash_yaml: render_clash_map(&map)?,
    })
}

fn parse_vmess(line: &str) -> Option<ParsedUriProxy> {
    let payload = line.strip_prefix("vmess://")?.trim();
    let decoded = decode_base64_lossy(payload)?;
    let obj: Value = serde_json::from_str(&decoded).ok()?;
    let server = validate::host(obj.get("add")?.as_str()?).ok()?;
    let port: u16 = match obj.get("port")? {
        Value::Number(n) => n.as_u64()?.try_into().ok()?,
        Value::String(s) => s.trim().parse().ok()?,
        _ => return None,
    };
    if port == 0 {
        return None;
    }
    let uuid = obj.get("id")?.as_str()?.trim().to_string();
    if uuid.is_empty() {
        return None;
    }
    let raw_name = obj.get("ps").and_then(|v| v.as_str());
    let name = clean_name(raw_name, &server, port);
    let aid: u64 = match obj.get("aid") {
        Some(Value::Number(n)) => n.as_u64().unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse().unwrap_or(0),
        _ => 0,
    };
    let cipher = obj
        .get("scy")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("auto");

    let mut map = Map::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String("vmess".into()));
    map.insert("server".into(), Value::String(server.clone()));
    map.insert("port".into(), Value::Number(port.into()));
    map.insert("uuid".into(), Value::String(uuid));
    map.insert("alterId".into(), Value::Number(aid.into()));
    map.insert("cipher".into(), Value::String(cipher.into()));
    map.insert("udp".into(), Value::Bool(true));

    if obj
        .get("tls")
        .and_then(|v| v.as_str())
        .is_some_and(|s| s.eq_ignore_ascii_case("tls"))
    {
        map.insert("tls".into(), Value::Bool(true));
    }
    if let Some(sni) = obj.get("sni").and_then(|v| v.as_str()) {
        insert_str(&mut map, "servername", sni);
    }
    let mut q = HashMap::new();
    for (src, dst) in [("net", "type"), ("path", "path"), ("host", "host")] {
        if let Some(v) = obj.get(src).and_then(|v| v.as_str()) {
            q.insert(dst.to_string(), v.to_string());
        }
    }
    apply_transport(&mut map, &q);
    Some(ParsedUriProxy {
        name,
        protocol: "vmess".into(),
        server,
        port,
        clash_yaml: render_clash_map(&map)?,
    })
}

fn parse_trojan(line: &str) -> Option<ParsedUriProxy> {
    let url = reqwest::Url::parse(line).ok()?;
    let server = validate::host(url.host_str()?).ok()?;
    let port = url.port().unwrap_or(443);
    let password = percent_decode(url.username());
    if password.is_empty() {
        return None;
    }
    let name = clean_name(url.fragment(), &server, port);
    let q = parse_query_map(&url);
    let mut map = Map::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String("trojan".into()));
    map.insert("server".into(), Value::String(server.clone()));
    map.insert("port".into(), Value::Number(port.into()));
    map.insert("password".into(), Value::String(password));
    map.insert("udp".into(), Value::Bool(true));
    if let Some(sni) = q.get("sni").or_else(|| q.get("peer")) {
        insert_str(&mut map, "sni", sni);
    }
    if let Some(fp) = q.get("fp") {
        insert_str(&mut map, "client-fingerprint", fp);
    }
    apply_common_tls_params(&mut map, &q);
    apply_transport(&mut map, &q);
    Some(ParsedUriProxy {
        name,
        protocol: "trojan".into(),
        server,
        port,
        clash_yaml: render_clash_map(&map)?,
    })
}

fn parse_ss(line: &str) -> Option<ParsedUriProxy> {
    let rest = line.strip_prefix("ss://")?.trim();
    let (main_part, frag) = match rest.split_once('#') {
        Some((a, b)) => (a, Some(b)),
        None => (rest, None),
    };
    let (main_no_query, query_raw) = match main_part.split_once('?') {
        Some((a, b)) => (a, Some(b)),
        None => (main_part, None),
    };
    let (cipher, password, host_port) = if let Some((user_info, hp)) = main_no_query.rsplit_once('@')
    {
        let decoded = decode_base64_lossy(user_info)
            .filter(|d| d.contains(':'))
            .unwrap_or_else(|| percent_decode(user_info));
        let (c, p) = decoded.split_once(':')?;
        (c.to_string(), p.to_string(), hp.to_string())
    } else {
        let decoded = decode_base64_lossy(main_no_query)?;
        let (user_info, hp) = decoded.rsplit_once('@')?;
        let (c, p) = user_info.split_once(':')?;
        (c.to_string(), p.to_string(), hp.to_string())
    };
    let (raw_host, raw_port) = split_host_port(&host_port)?;
    let server = validate::host(raw_host).ok()?;
    let port: u16 = raw_port.parse().ok()?;
    if port == 0 || cipher.is_empty() {
        return None;
    }
    let name = clean_name(frag, &server, port);
    let mut map = Map::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String("ss".into()));
    map.insert("server".into(), Value::String(server.clone()));
    map.insert("port".into(), Value::Number(port.into()));
    map.insert("cipher".into(), Value::String(cipher));
    map.insert("password".into(), Value::String(password));
    map.insert("udp".into(), Value::Bool(true));
    if let Some(qs) = query_raw {
        for pair in qs.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if k.eq_ignore_ascii_case("plugin") {
                    let decoded = percent_decode(v);
                    let mut parts = decoded.split(';');
                    if let Some(raw_plugin) = parts.next().map(str::trim).filter(|s| !s.is_empty()) {
                        let plugin_name = if raw_plugin == "obfs-local" || raw_plugin == "simple-obfs" {
                            "obfs"
                        } else {
                            raw_plugin
                        };
                        map.insert("plugin".into(), Value::String(plugin_name.to_string()));
                        let mut opts = Map::new();
                        for kv in parts {
                            if let Some((pk, pv)) = kv.split_once('=') {
                                let key = match pk.trim() {
                                    "obfs" => "mode",
                                    "obfs-host" => "host",
                                    other => other,
                                };
                                opts.insert(key.to_string(), Value::String(pv.trim().to_string()));
                            }
                        }
                        if !opts.is_empty() {
                            map.insert("plugin-opts".into(), Value::Object(opts));
                        }
                    }
                }
            }
        }
    }
    Some(ParsedUriProxy {
        name,
        protocol: "ss".into(),
        server,
        port,
        clash_yaml: render_clash_map(&map)?,
    })
}

fn parse_hysteria2(line: &str) -> Option<ParsedUriProxy> {
    let normalized = if let Some(rest) = line.strip_prefix("hy2://") {
        format!("hysteria2://{rest}")
    } else {
        line.to_string()
    };
    let url = reqwest::Url::parse(&normalized).ok()?;
    let server = validate::host(url.host_str()?).ok()?;
    let port = url.port().unwrap_or(443);
    let password = percent_decode(url.username());
    let name = clean_name(url.fragment(), &server, port);
    let q = parse_query_map(&url);
    let mut map = Map::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String("hysteria2".into()));
    map.insert("server".into(), Value::String(server.clone()));
    map.insert("port".into(), Value::Number(port.into()));
    if !password.is_empty() {
        map.insert("password".into(), Value::String(password));
    }
    if let Some(sni) = q.get("sni") {
        insert_str(&mut map, "sni", sni);
    }
    if let Some(obfs) = q.get("obfs") {
        insert_str(&mut map, "obfs", obfs);
    }
    if let Some(obfs_pw) = q.get("obfs-password") {
        insert_str(&mut map, "obfs-password", obfs_pw);
    }
    if let Some(mport) = q.get("mport") {
        insert_str(&mut map, "ports", mport);
    }
    if let Some(pin) = q.get("pinsha256") {
        insert_str(&mut map, "fingerprint", pin);
    }
    apply_common_tls_params(&mut map, &q);
    Some(ParsedUriProxy {
        name,
        protocol: "hysteria2".into(),
        server,
        port,
        clash_yaml: render_clash_map(&map)?,
    })
}

fn parse_tuic(line: &str) -> Option<ParsedUriProxy> {
    let url = reqwest::Url::parse(line).ok()?;
    let server = validate::host(url.host_str()?).ok()?;
    let port = url.port().unwrap_or(443);
    let uuid = percent_decode(url.username());
    let password = url.password().map(percent_decode).unwrap_or_default();
    let name = clean_name(url.fragment(), &server, port);
    let q = parse_query_map(&url);
    let mut map = Map::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String("tuic".into()));
    map.insert("server".into(), Value::String(server.clone()));
    map.insert("port".into(), Value::Number(port.into()));
    if !uuid.is_empty() {
        map.insert("uuid".into(), Value::String(uuid));
    }
    if !password.is_empty() {
        map.insert("password".into(), Value::String(password));
    }
    if let Some(sni) = q.get("sni") {
        insert_str(&mut map, "sni", sni);
    }
    if let Some(cc) = q.get("congestion_control") {
        insert_str(&mut map, "congestion-controller", cc);
    }
    apply_common_tls_params(&mut map, &q);
    Some(ParsedUriProxy {
        name,
        protocol: "tuic".into(),
        server,
        port,
        clash_yaml: render_clash_map(&map)?,
    })
}

fn quic_base(url: &reqwest::Url, kind: &str) -> Option<(Map<String, Value>, String, String, u16)> {
    let server = validate::host(url.host_str()?).ok()?;
    let port = url.port().unwrap_or(443);
    let name = clean_name(url.fragment(), &server, port);
    let mut map = Map::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String(kind.into()));
    map.insert("server".into(), Value::String(server.clone()));
    map.insert("port".into(), Value::Number(port.into()));
    map.insert("udp".into(), Value::Bool(true));
    Some((map, name, server, port))
}

fn parse_anytls(line: &str) -> Option<ParsedUriProxy> {
    let url = reqwest::Url::parse(line).ok()?;
    let (mut map, name, server, port) = quic_base(&url, "anytls")?;
    let q = parse_query_map(&url);
    insert_str(&mut map, "password", &percent_decode(url.username()));
    if let Some(sni) = q.get("sni").or_else(|| q.get("peer")) {
        insert_str(&mut map, "sni", sni);
    }
    if let Some(fp) = q.get("fp") {
        insert_str(&mut map, "client-fingerprint", fp);
    }
    apply_common_tls_params(&mut map, &q);
    Some(ParsedUriProxy { name, protocol: "anytls".into(), server, port, clash_yaml: render_clash_map(&map)? })
}

/// Hysteria v1：Mihomo 要求 up/down 带宽，链接缺省时给保守值避免整份配置加载失败。
fn parse_hysteria(line: &str) -> Option<ParsedUriProxy> {
    let url = reqwest::Url::parse(line).ok()?;
    let (mut map, name, server, port) = quic_base(&url, "hysteria")?;
    let q = parse_query_map(&url);
    for (src, dst) in [("auth", "auth-str"), ("peer", "sni"), ("sni", "sni"), ("obfsparam", "obfs"), ("protocol", "protocol"), ("mport", "ports")] {
        if let Some(v) = q.get(src) {
            insert_str(&mut map, dst, v);
        }
    }
    insert_str(&mut map, "up", q.get("upmbps").map_or("30", String::as_str));
    insert_str(&mut map, "down", q.get("downmbps").map_or("100", String::as_str));
    apply_common_tls_params(&mut map, &q);
    Some(ParsedUriProxy { name, protocol: "hysteria".into(), server, port, clash_yaml: render_clash_map(&map)? })
}

fn parse_socks_or_http(line: &str, protocol: &str) -> Option<ParsedUriProxy> {
    let url = reqwest::Url::parse(line).ok()?;
    let server = validate::host(url.host_str()?).ok()?;
    let default_port = if protocol == "socks5" { 1080 } else { 8080 };
    let port = url.port().unwrap_or(default_port);
    let name = clean_name(url.fragment(), &server, port);
    let mut map = Map::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String(protocol.into()));
    map.insert("server".into(), Value::String(server.clone()));
    map.insert("port".into(), Value::Number(port.into()));
    if !url.username().is_empty() {
        map.insert("username".into(), Value::String(percent_decode(url.username())));
    }
    if let Some(pw) = url.password() {
        map.insert("password".into(), Value::String(percent_decode(pw)));
    }
    if line.starts_with("https://") {
        map.insert("tls".into(), Value::Bool(true));
    }
    Some(ParsedUriProxy {
        name,
        protocol: protocol.into(),
        server,
        port,
        clash_yaml: render_clash_map(&map)?,
    })
}

pub fn split_host_port(hp: &str) -> Option<(&str, &str)> {
    let trimmed = hp.trim().trim_end_matches('/');
    if let Some(rest) = trimmed.strip_prefix('[') {
        let (host, port_part) = rest.split_once("]:")?;
        Some((host, port_part))
    } else {
        trimmed.rsplit_once(':')
    }
}

pub fn parse_proxy_uri(line: &str) -> Option<ParsedUriProxy> {
    let trimmed = line.trim();
    if trimmed.starts_with("vless://") {
        parse_vless(trimmed)
    } else if trimmed.starts_with("vmess://") {
        parse_vmess(trimmed)
    } else if trimmed.starts_with("trojan://") {
        parse_trojan(trimmed)
    } else if trimmed.starts_with("ss://") {
        parse_ss(trimmed)
    } else if trimmed.starts_with("hysteria2://") || trimmed.starts_with("hy2://") {
        parse_hysteria2(trimmed)
    } else if trimmed.starts_with("anytls://") {
        parse_anytls(trimmed)
    } else if trimmed.starts_with("hysteria://") {
        parse_hysteria(trimmed)
    } else if trimmed.starts_with("tuic://") {
        parse_tuic(trimmed)
    } else if trimmed.starts_with("socks5://") || trimmed.starts_with("socks://") {
        parse_socks_or_http(trimmed, "socks5")
    } else if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        parse_socks_or_http(trimmed, "http")
    } else {
        super::plain::to_socks_uri(trimmed).and_then(|uri| parse_socks_or_http(&uri, "socks5"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_standard_and_urlsafe_base64() {
        assert_eq!(decode_base64_lossy("aGVsbG8td29ybGQ=").as_deref(), Some("hello-world"));
        assert_eq!(decode_base64_lossy("aGVsbG8td29ybGQ").as_deref(), Some("hello-world"));
        assert!(decode_base64_lossy("not valid!@#").is_none());
    }

    #[test]
    fn userinfo_plus_and_sip002_plain_credentials_survive() {
        let trojan = parse_proxy_uri("trojan://ab+cd%2Bef@jp.example.com:443#a+b").unwrap();
        assert!(trojan.clash_yaml.contains("\"password\":\"ab+cd+ef\""));
        assert_eq!(trojan.name, "a+b");
        let ss = parse_proxy_uri("ss://2022-blake3-aes-128-gcm:YWJjZA%3D%3D@sg.example.com:8388#SG").unwrap();
        assert!(ss.clash_yaml.contains("\"cipher\":\"2022-blake3-aes-128-gcm\""));
        assert!(ss.clash_yaml.contains("\"password\":\"YWJjZA==\""));
    }

    #[test]
    fn parses_vless_vmess_trojan_ss_hy2_and_tuic() {
        let vless = parse_proxy_uri(
            "vless://11111111-1111-1111-1111-111111111111@203.0.113.10:443?security=reality&sni=www.cisco.com&fp=chrome&pbk=pubk123&sid=ab12&flow=xtls-rprx-vision#%F0%9F%87%BA%F0%9F%87%B8%20LA-01",
        )
        .unwrap();
        assert_eq!(vless.protocol, "vless");
        assert_eq!(vless.server, "203.0.113.10");
        assert_eq!(vless.port, 443);
        assert!(vless.clash_yaml.contains("\"public-key\":\"pubk123\""));

        let trojan = parse_proxy_uri("trojan://secretpass@jp.example.com:8443?sni=jp.example.com#Tokyo").unwrap();
        assert_eq!(trojan.protocol, "trojan");
        assert_eq!(trojan.port, 8443);

        let ss = parse_proxy_uri("ss://YWVzLTI1Ni1nY206cHcxMjM=@sg.example.com:8388#SG").unwrap();
        assert_eq!(ss.protocol, "ss");
        assert_eq!(ss.server, "sg.example.com");

        let hy2 = parse_proxy_uri("hy2://pass@198.51.100.5:443?sni=hy2.example.com&obfs=salamander#HK").unwrap();
        assert_eq!(hy2.protocol, "hysteria2");
        assert!(hy2.clash_yaml.contains("\"obfs\":\"salamander\""));

        let any = parse_proxy_uri("anytls://p%40ss@203.0.113.30:8443?sni=a.example.com&fp=safari&insecure=1#AT").unwrap();
        assert_eq!((any.protocol.as_str(), any.port), ("anytls", 8443));
        for want in ["\"password\":\"p@ss\"", "\"client-fingerprint\":\"safari\"", "\"skip-cert-verify\":true"] {
            assert!(any.clash_yaml.contains(want), "{want}");
        }
        let hy = parse_proxy_uri("hysteria://203.0.113.31:443?auth=tok&peer=h.example.com&upmbps=50&obfsParam=xp#HY").unwrap();
        assert_eq!(hy.protocol, "hysteria");
        for want in ["\"auth-str\":\"tok\"", "\"sni\":\"h.example.com\"", "\"up\":\"50\"", "\"down\":\"100\"", "\"obfs\":\"xp\""] {
            assert!(hy.clash_yaml.contains(want), "{want}");
        }

        let vmess_b64 = "eyJ2IjoiMiIsInBzIjoiSlAtVk1lc3MiLCJhZGQiOiIxOTguNTEuMTAwLjkiLCJwb3J0IjoiMTAwODYiLCJpZCI6InV1aWQtMSIsImFpZCI6IjAiLCJuZXQiOiJ3cyIsInBhdGgiOiIvd3MiLCJ0bHMiOiJ0bHMifQ==";
        let vmess = parse_proxy_uri(&format!("vmess://{vmess_b64}")).unwrap();
        assert_eq!(vmess.protocol, "vmess");
        assert_eq!(vmess.port, 10086);
        assert!(vmess.clash_yaml.contains("\"ws-opts\""));
    }
}
