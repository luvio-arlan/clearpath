//! Fail-closed config sanitizer: the core runs as root, so a user-supplied YAML must not be able
//! to open new control surfaces, bind privileged ports, or read/write outside the run directory.

use serde_yaml::{Mapping, Value};

/// Keys removed outright; the controller is re-added below with helper-owned values only.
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
/// File-bearing keys anywhere in the tree (proxy TLS material, ssh keys); inline PEM is allowed.
const FILE_KEYS: [&str; 5] = ["private-key", "certificate", "ca", "private-key-path", "ech-key-path"];
const PROVIDER_SECTIONS: [&str; 2] = ["proxy-providers", "rule-providers"];
const MAX_LOG_LEVEL: [&str; 3] = ["warning", "error", "silent"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Controller {
    pub addr: String,
    pub secret: String,
}

#[derive(Debug)]
pub struct Sanitized {
    pub yaml: String,
    /// The `tun` section; a change here needs a core restart instead of a hot reload.
    pub tun: Value,
    pub tun_enabled: bool,
}

fn key<'a>(m: &'a Mapping, k: &str) -> Option<&'a Value> {
    m.get(Value::String(k.to_string()))
}

/// Relative, `..`-free, non-rooted paths only: mihomo resolves them under `-d <run dir>`.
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

fn check_port(path: &str, v: &Value) -> Result<(), String> {
    match v.as_u64() {
        Some(p) if p != 0 && p < 1024 => Err(format!("{path} 使用特权端口 {p}，已拒绝")),
        Some(p) if p > 65535 => Err(format!("{path} 端口无效")),
        _ => Ok(()),
    }
}

fn walk_file_keys(v: &Value, path: &str) -> Result<(), String> {
    match v {
        Value::Mapping(m) => {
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
    }
    Ok(())
}

pub fn sanitize(raw: &str, controller: &Controller) -> Result<Sanitized, String> {
    let parsed: Value = serde_yaml::from_str(raw).map_err(|e| format!("配置不是有效的 YAML：{e}"))?;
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
    walk_file_keys(&Value::Mapping(root.clone()), "$")?;

    if let Some(Value::Mapping(tun)) = root.get_mut(Value::String("tun".into())) {
        tun.remove(Value::String("file-descriptor".into()));
    }
    let level = key(&root, "log-level").and_then(Value::as_str).unwrap_or_default();
    if !MAX_LOG_LEVEL.contains(&level) {
        // The core log file is root-owned and unrotated; per-connection info logs would grow unbounded.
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
    let yaml = serde_yaml::to_string(&Value::Mapping(root)).map_err(|e| e.to_string())?;
    Ok(Sanitized { yaml, tun, tun_enabled })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctl() -> Controller {
        Controller { addr: "127.0.0.1:41234".into(), secret: "s3cret".into() }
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
        let v: Value = serde_yaml::from_str(&out.yaml).unwrap();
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
        assert!(reject("listeners:\n  - {name: a, type: http, port: 443}\n").contains("listeners[0].port"));
        assert!(reject("listeners:\n  - {name: t, type: tun}\n").contains("TUN"));
        assert!(reject("rule-providers:\n  r: {type: file, path: /etc/passwd, behavior: domain}\n").contains("越出运行目录"));
        assert!(reject("proxy-providers:\n  p: {type: http, url: 'https://x', path: ../../x.yaml}\n").contains("越出运行目录"));
        assert!(reject("rule-providers:\n  r: {type: file, behavior: domain}\n").contains("缺少 path"));
        assert!(reject("proxies:\n  - {name: s, type: ssh, server: h, port: 22, private-key: /var/root/.ssh/id_ed25519}\n").contains("private-key"));
        assert!(reject("proxies:\n  - {name: t, type: tuic, ca: 'C:\\\\certs\\\\ca.pem'}\n").contains(".ca"));
        assert!(reject("- just\n- a list\n").contains("映射"));
    }

    #[test]
    fn keeps_inline_material_relative_providers_and_ws_paths() {
        let ok = sanitize(
            "port: 0\nmixed-port: 7897\nrule-providers:\n  r: {type: http, url: 'https://x', path: ./rules/r.yaml, behavior: domain}\nproxies:\n  - {name: w, type: wireguard, private-key: eCtXsJZ27+4PbhDkHnB923tkUn2Gj59wZw5wFA75MnU=}\n  - {name: v, type: vless, network: ws, ws-opts: {path: /ray}}\n  - {name: s, type: ssh, private-key: \"-----BEGIN OPENSSH PRIVATE KEY-----\\nabc\"}\n",
            &ctl(),
        );
        assert!(ok.is_ok(), "{ok:?}");
        assert!(!ok.unwrap().tun_enabled);
        assert!(is_contained_path("geo/geosite.dat") && !is_contained_path("~/x") && !is_contained_path("a/../../b"));
    }
}
