use yaml_serde::{Mapping, Value};

const STRIPPED_KEYS: [&str; 13] = [
    "external-controller",
    "external-controller-tls",
    "external-controller-unix",
    "external-controller-pipe",
    "external-controller-cors",
    "external-ui",
    "external-ui-url",
    "external-ui-name",
    "external-doh-server",
    "secret",
    "tls",
    "script",
    "experimental",
];
const PORT_KEYS: [&str; 5] = ["port", "socks-port", "mixed-port", "redir-port", "tproxy-port"];
const FILE_KEYS: [&str; 5] = ["private-key", "certificate", "ca", "private-key-path", "ech-key-path"];
const PROVIDER_SECTIONS: [&str; 2] = ["proxy-providers", "rule-providers"];
const MAX_LOG_LEVEL: [&str; 3] = ["warning", "error", "silent"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Controller {
    pub addr: String,
    pub secret: String,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Sanitized {
    pub yaml: String,
    pub tun: Value,
    pub tun_enabled: bool,
    pub mode: String,
    pub fake_ip: Value,
    pub has_providers: bool,
}

impl Sanitized {
    pub fn fake_ip_enabled(&self) -> bool {
        self.fake_ip.as_sequence().is_some_and(|dns| {
            dns.first().and_then(Value::as_bool) == Some(true)
                && dns.get(1).and_then(Value::as_str).is_some_and(|mode| mode.eq_ignore_ascii_case("fake-ip"))
        })
    }
}

fn fake_ip_signature(root: &Mapping) -> Value {
    let Some(Value::Mapping(dns)) = key(root, "dns") else {
        return Value::Null;
    };
    Value::Sequence(
        ["enable", "enhanced-mode", "fake-ip-range", "fake-ip-filter-mode", "fake-ip-filter"]
            .into_iter()
            .map(|k| key(dns, k).cloned().unwrap_or(Value::Null))
            .collect(),
    )
}

pub fn inspect_applied(raw: &str) -> Sanitized {
    let Ok(Value::Mapping(root)) = yaml_serde::from_str::<Value>(raw) else {
        return Sanitized::default();
    };
    let tun = key(&root, "tun").cloned().unwrap_or(Value::Null);
    let tun_enabled = tun.as_mapping().and_then(|m| key(m, "enable")).and_then(Value::as_bool).unwrap_or(false);
    let mode = key(&root, "mode").and_then(Value::as_str).unwrap_or("rule").to_ascii_lowercase();
    let fake_ip = fake_ip_signature(&root);
    let has_providers = PROVIDER_SECTIONS.iter().any(|s| key(&root, s).is_some());
    Sanitized { yaml: raw.to_string(), tun, tun_enabled, mode, fake_ip, has_providers }
}

fn key<'a>(m: &'a Mapping, k: &str) -> Option<&'a Value> {
    m.get(Value::String(k.to_string()))
}

pub fn is_contained_path(raw: &str) -> bool {
    let s = raw.trim();
    !s.is_empty()
        && !s.starts_with(['/', '\\', '~'])
        && !s.contains(':')
        && !s.contains('\0')
        && s.split(['/', '\\']).all(|seg| seg != "..")
}

fn is_inline_material(s: &str) -> bool {
    s.contains("-----BEGIN")
        || (s.len() >= 40
            && s.ends_with('=')
            && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '=')))
}

fn check_port_num(path: &str, p: u64) -> Result<(), String> {
    if p != 0 && p < 1024 {
        Err(format!("{path} 使用特权端口 {p}，已拒绝"))
    } else if p > 65535 {
        Err(format!("{path} 端口无效"))
    } else {
        Ok(())
    }
}

fn check_port(path: &str, v: &Value) -> Result<(), String> {
    if let Some(p) = v.as_u64() {
        return check_port_num(path, p);
    }
    if let Some(s) = v.as_str() {
        for part in s.split(',').map(str::trim).filter(|p| !p.is_empty()) {
            for bound in part.split(['-', '/']).map(str::trim).filter(|p| !p.is_empty()) {
                let p = bound.parse::<u64>().map_err(|_| format!("{path} 端口无效"))?;
                check_port_num(path, p)?;
            }
        }
        return Ok(());
    }
    Ok(())
}

fn walk_mapping_file_keys(m: &Mapping, path: &str) -> Result<(), String> {
    for (k, child) in m {
        let name = k.as_str().unwrap_or_default();
        let here = format!("{path}.{name}");
        if FILE_KEYS.contains(&name) {
            if let Some(s) = child.as_str() {
                if !is_inline_material(s) && !is_contained_path(s) {
                    return Err(format!("{here} 引用了运行目录之外的文件"));
                }
            }
        }
        walk_file_keys(child, &here)?;
    }
    Ok(())
}

fn walk_file_keys(v: &Value, path: &str) -> Result<(), String> {
    match v {
        Value::Mapping(m) => walk_mapping_file_keys(m, path),
        Value::Sequence(items) => items
            .iter()
            .enumerate()
            .try_for_each(|(i, item)| walk_file_keys(item, &format!("{path}[{i}]"))),
        Value::Tagged(t) => walk_file_keys(&t.value, path),
        _ => Ok(()),
    }
}

fn check_providers(root: &Mapping) -> Result<(), String> {
    for section in PROVIDER_SECTIONS {
        let Some(Value::Mapping(providers)) = key(root, section) else { continue };
        for (name, provider) in providers {
            let name = name.as_str().unwrap_or_default();
            let Value::Mapping(p) = provider else {
                return Err(format!("{section}.{name} 格式无效"));
            };
            let kind = key(p, "type").and_then(Value::as_str).unwrap_or_default();
            match key(p, "path") {
                Some(Value::String(path)) if !is_contained_path(path) => {
                    return Err(format!("{section}.{name}.path 越出运行目录"));
                }
                Some(Value::String(_)) => {}
                Some(_) => return Err(format!("{section}.{name}.path 格式无效")),
                None if kind == "file" => return Err(format!("{section}.{name} 缺少 path")),
                None => {}
            }
        }
    }
    Ok(())
}

fn check_listeners(root: &Mapping) -> Result<(), String> {
    let Some(listeners) = key(root, "listeners") else { return Ok(()) };
    let Value::Sequence(items) = listeners else { return Err("listeners 格式无效".into()) };
    for (i, item) in items.iter().enumerate() {
        let Value::Mapping(l) = item else { return Err(format!("listeners[{i}] 格式无效")) };
        if key(l, "type").and_then(Value::as_str).is_some_and(|t| t.eq_ignore_ascii_case("tun")) {
            return Err(format!("listeners[{i}] 不允许额外的 TUN 监听"));
        }
        if let Some(port) = key(l, "port") {
            check_port(&format!("listeners[{i}].port"), port)?;
        }
        if let Some(ports) = key(l, "ports") {
            check_port(&format!("listeners[{i}].ports"), ports)?;
        }
    }
    Ok(())
}

fn check_dns_listen(root: &Mapping) -> Result<(), String> {
    let Some(Value::Mapping(dns)) = key(root, "dns") else { return Ok(()) };
    let Some(listen) = key(dns, "listen").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(());
    };
    let Some((host, port_raw)) = listen.rsplit_once(':') else {
        return Err(format!("dns.listen 格式无效：{listen}"));
    };
    let host_clean = host.trim().trim_start_matches('[').trim_end_matches(']');
    let is_loopback = host_clean.eq_ignore_ascii_case("localhost")
        || host_clean.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback());
    if !is_loopback {
        return Err(format!("dns.listen 仅允许绑定回环地址：{listen}"));
    }
    let port = port_raw.trim().parse::<u64>().map_err(|_| format!("dns.listen 端口无效：{listen}"))?;
    check_port_num("dns.listen", port)
}

fn check_fake_ip_range(root: &Mapping) -> Result<(), String> {
    let Some(Value::Mapping(dns)) = key(root, "dns") else { return Ok(()) };
    if !key(dns, "enhanced-mode").and_then(Value::as_str).is_some_and(|m| m.eq_ignore_ascii_case("fake-ip")) {
        return Ok(());
    }
    let Some(raw) = key(dns, "fake-ip-range").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(());
    };
    let Some((addr, prefix)) = raw.split_once('/') else {
        return Err(format!("dns.fake-ip-range 格式无效：{raw}"));
    };
    let Ok(_) = addr.parse::<std::net::Ipv4Addr>() else {
        return Err(format!("dns.fake-ip-range 须为合法 IPv4 网段：{raw}"));
    };
    let Ok(len) = prefix.parse::<u8>() else {
        return Err(format!("dns.fake-ip-range 前缀长度无效：{raw}"));
    };
    // Mihomo TUN 固定占用网段前 4 个地址（/30，含 .3 广播地址），Fake-IP 池从 +4 开始分配，前缀须 <= 29。
    if len > 29 {
        return Err(format!("dns.fake-ip-range 前缀 /{len} 过小（需 <= /29 以避开 TUN /30 保留段）"));
    }
    Ok(())
}

pub fn sanitize(raw: &str, controller: &Controller) -> Result<Sanitized, String> {
    let parsed: Value = yaml_serde::from_str(raw).map_err(|e| format!("配置不是有效的 YAML：{e}"))?;
    let Value::Mapping(mut root) = parsed else {
        return Err("配置顶层必须是映射".into());
    };
    for k in STRIPPED_KEYS {
        root.remove(Value::String(k.to_string()));
    }
    for k in PORT_KEYS {
        if let Some(v) = key(&root, k) {
            check_port(k, v)?;
        }
    }
    check_listeners(&root)?;
    check_providers(&root)?;
    check_dns_listen(&root)?;
    check_fake_ip_range(&root)?;
    walk_mapping_file_keys(&root, "$")?;

    if let Some(Value::Mapping(tun)) = root.get_mut(Value::String("tun".into())) {
        tun.remove(Value::String("file-descriptor".into()));
    }
    let level = key(&root, "log-level").and_then(Value::as_str).unwrap_or_default();
    if !MAX_LOG_LEVEL.contains(&level) {
        root.insert("log-level".into(), "warning".into());
    }
    root.insert("external-controller".into(), controller.addr.clone().into());
    root.insert("secret".into(), controller.secret.clone().into());

    let tun = key(&root, "tun").cloned().unwrap_or(Value::Null);
    let tun_enabled = tun
        .as_mapping()
        .and_then(|m| key(m, "enable"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mode = key(&root, "mode").and_then(Value::as_str).unwrap_or("rule").to_ascii_lowercase();
    let fake_ip = fake_ip_signature(&root);
    let has_providers = PROVIDER_SECTIONS.iter().any(|s| key(&root, s).is_some());
    let yaml = yaml_serde::to_string(&Value::Mapping(root)).map_err(|e| e.to_string())?;
    Ok(Sanitized { yaml, tun, tun_enabled, mode, fake_ip, has_providers })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctl() -> Controller {
        Controller { addr: "127.0.0.1:41234".into(), secret: "s3cret".into() }
    }

    #[test]
    fn applied_dns_requires_enable_and_exact_mode() {
        assert!(inspect_applied("dns: {enable: true, enhanced-mode: fake-ip}").fake_ip_enabled());
        for yaml in ["dns: {enable: false, enhanced-mode: fake-ip}", "dns: {enable: true, enhanced-mode: redir-host, fake-ip-filter: []}", "# fake-ip"] {
            assert!(!inspect_applied(yaml).fake_ip_enabled());
        }
    }

    fn reject(yaml: &str) -> String {
        sanitize(yaml, &ctl()).expect_err(yaml)
    }

    #[test]
    fn forces_helper_controller_and_strips_control_surfaces() {
        let out = sanitize(
            "mixed-port: 7897\nexternal-controller: 0.0.0.0:9090\nexternal-controller-unix: /tmp/x.sock\nsecret: user\nexternal-ui: /etc\nexternal-ui-url: https://x\nlog-level: debug\ntun:\n  enable: true\n  file-descriptor: 3\n",
            &ctl(),
        )
        .unwrap();
        let v: Value = yaml_serde::from_str(&out.yaml).unwrap();
        assert_eq!(v["external-controller"], Value::from("127.0.0.1:41234"));
        assert_eq!(v["secret"], Value::from("s3cret"));
        assert_eq!(v["log-level"], Value::from("warning"));
        for k in ["external-controller-unix", "external-ui", "external-ui-url"] {
            assert!(v.get(k).is_none(), "{k}");
        }
        assert!(out.tun_enabled && v["tun"].get("file-descriptor").is_none());
    }

    #[test]
    fn rejects_privileged_ports_extra_tun_and_escaping_paths() {
        assert!(reject("mixed-port: 80\n").contains("特权端口"));
        assert!(reject("mixed-port: \"80\"\n").contains("特权端口"));
        assert!(reject("listeners:\n  - {name: a, type: http, port: 443}\n").contains("listeners[0].port"));
        assert!(reject("listeners:\n  - {name: a, type: http, ports: \"80,443\"}\n").contains("listeners[0].ports"));
        assert!(reject("listeners:\n  - {name: t, type: tun}\n").contains("TUN"));
        assert!(reject("rule-providers:\n  r: {type: file, path: /etc/passwd, behavior: domain}\n").contains("越出运行目录"));
        assert!(reject("proxy-providers:\n  p: {type: http, url: 'https://x', path: ../../x.yaml}\n").contains("越出运行目录"));
        assert!(reject("rule-providers:\n  r: {type: file, behavior: domain}\n").contains("缺少 path"));
        assert!(reject("proxies:\n  - {name: s, type: ssh, server: h, port: 22, private-key: /var/root/.ssh/id_ed25519}\n").contains("private-key"));
        assert!(reject("proxies:\n  - {name: t, type: tuic, ca: 'C:\\\\certs\\\\ca.pem'}\n").contains(".ca"));
        assert!(reject("dns:\n  enhanced-mode: fake-ip\n  fake-ip-range: 198.18.0.1/30\n").contains("<= /29"));
        assert!(reject("dns:\n  enhanced-mode: fake-ip\n  fake-ip-range: not-a-cidr\n").contains("fake-ip-range"));
        assert!(reject("dns:\n  listen: 0.0.0.0:1053\n").contains("回环"));
        assert!(reject("dns:\n  listen: 127.0.0.1:53\n").contains("特权端口"));
        assert!(reject("dns:\n  listen: \"[::]:1053\"\n").contains("回环"));
        assert!(reject("- just\n- a list\n").contains("映射"));
    }

    #[test]
    fn keeps_inline_material_relative_providers_and_ws_paths() {
        let ok = sanitize(
            "port: 0\nmixed-port: 7897\ndns:\n  listen: 127.0.0.1:1053\nrule-providers:\n  r: {type: http, url: 'https://x', path: ./rules/r.yaml, behavior: domain}\nproxies:\n  - {name: w, type: wireguard, private-key: eCtXsJZ27+4PbhDkHnB923tkUn2Gj59wZw5wFA75MnU=}\n  - {name: v, type: vless, network: ws, ws-opts: {path: /ray}}\n  - {name: s, type: ssh, private-key: \"-----BEGIN OPENSSH PRIVATE KEY-----\\nabc\"}\n",
            &ctl(),
        );
        assert!(ok.is_ok(), "{ok:?}");
        assert!(!ok.unwrap().tun_enabled);
        assert!(is_contained_path("geo/geosite.dat") && !is_contained_path("~/x") && !is_contained_path("a/../../b"));
    }
}
