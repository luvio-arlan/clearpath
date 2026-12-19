use super::super::models::{ConfigValidationIssue, CustomConfig, ProxyChain};
use super::super::parser::InternalProxy;
use super::{proxy_field_value, set_proxy_field, yaml_str};
use yaml_serde::{Mapping, Value};
use std::collections::HashSet;
use std::sync::OnceLock;

/// 链式中转的「自动择优」中转：既是配置里的 relay 取值，也是合成出的 url-test 组名。
pub const RELAY_POOL: &str = "⛓ 中转择优";
/// 出口探针：本机回环监听 + 隐藏 select 组，用于实测任意节点的真实出口 IP。
pub const PROBE_GROUP: &str = "🔍 出口探针";
pub const PROBE_LISTENER: &str = "clearpath-exit-probe";

static PROBE_PORT: OnceLock<u16> = OnceLock::new();

/// 探针监听的候选端口（固定小集合，便于内核在应用重启后仍被找到）。
pub fn probe_candidates(mixed_port: u16) -> [u16; 4] {
    let base = if mixed_port > 55_000 { mixed_port - 10_000 } else { mixed_port + 10_000 };
    [base, base + 1, base + 2, base + 3]
}

/// 进程内首次合成时取第一个空闲候选并固定：推导端口可能被别的程序占用，
/// 那样探针请求会落到别人的进程上。仍可能被抢占，故探测前还会经内核连接表核验监听者身份。
pub fn probe_port(mixed_port: u16) -> u16 {
    *PROBE_PORT.get_or_init(|| {
        let cands = probe_candidates(mixed_port);
        let free = |p: &u16| std::net::TcpListener::bind(("127.0.0.1", *p)).is_ok();
        cands.iter().copied().find(|p| free(p)).unwrap_or(cands[0])
    })
}

// 这些协议自身跑在 UDP 上，经 dialer-proxy 串联时中转必须能转发 UDP。
fn udp_transport(proto: &str) -> bool {
    matches!(proto.to_ascii_lowercase().as_str(), "hysteria" | "hysteria2" | "tuic" | "wireguard")
}

// Mihomo 中 ss/vmess/vless/trojan/socks5 的 udp 默认关闭；http/ssh 不能转发 UDP。
fn relay_carries_udp(proto: &str, udp: Option<bool>) -> bool {
    let proto = proto.to_ascii_lowercase();
    udp_transport(&proto) || (!matches!(proto.as_str(), "http" | "ssh") && udp == Some(true))
}

pub(super) fn same_entry_host(a: &str, b: &str) -> bool {
    let norm = |s: &str| s.trim().trim_start_matches('[').trim_end_matches(']').trim_end_matches('.').to_ascii_lowercase();
    let a = norm(a);
    !a.is_empty() && a == norm(b)
}

fn issue(code: &str, message: String) -> ConfigValidationIssue {
    ConfigValidationIssue { severity: "warn".into(), code: code.into(), line: None, message }
}

fn missing(c: &ProxyChain) -> ConfigValidationIssue {
    issue("CHAIN_NODE_MISSING", format!("链式中转 {} → {} 引用的节点不在任何已导入订阅中，已跳过", c.relay, c.landing))
}

fn looped(c: &ProxyChain) -> ConfigValidationIssue {
    issue("CHAIN_SAME_ENTRY", format!("链式中转 {} → {} 的两条线路从同一台服务器进入，串联只会绕回原机，已跳过", c.relay, c.landing))
}

fn no_udp(c: &ProxyChain) -> ConfigValidationIssue {
    issue("CHAIN_RELAY_NO_UDP", format!("落地 {} 基于 UDP（Hysteria/TUIC/WireGuard），中转 {} 未开启 UDP 转发，串联后可能无法连通", c.landing, c.relay))
}

fn pool_empty() -> ConfigValidationIssue {
    issue("CHAIN_RELAY_POOL_EMPTY", "「自动择优」没有可用的中转候选节点，相关链路已跳过".into())
}

/// 节点的最小视图，合成两种模式共用同一套串联判定。
struct Hop {
    name: String,
    server: String,
    proto: String,
    udp: Option<bool>,
}

fn enabled(cfg: &CustomConfig) -> impl Iterator<Item = &ProxyChain> {
    cfg.chains.iter().filter(|c| c.enabled)
}

/// 自动择优中转的候选：排除所有落地、与落地同入口的节点，落地走 UDP 时只留能转发 UDP 的。
fn pool_members(cfg: &CustomConfig, hops: &[Hop]) -> Vec<String> {
    let landings: Vec<&Hop> = enabled(cfg).filter_map(|c| hops.iter().find(|h| h.name == c.landing)).collect();
    let pool_landings: Vec<&Hop> = enabled(cfg)
        .filter(|c| c.relay == RELAY_POOL)
        .filter_map(|c| hops.iter().find(|h| h.name == c.landing))
        .collect();
    let need_udp = pool_landings.iter().any(|h| udp_transport(&h.proto));
    hops.iter()
        .filter(|h| !landings.iter().any(|l| l.name == h.name))
        .filter(|h| !pool_landings.iter().any(|l| same_entry_host(&l.server, &h.server)))
        .filter(|h| !need_udp || relay_carries_udp(&h.proto, h.udp))
        .map(|h| h.name.clone())
        .collect()
}

/// 逐条判定链路是否可建：返回 (relay, landing) 名称对；问题写入 issues。
fn plan(cfg: &CustomConfig, hops: &[Hop], pool_ok: bool, issues: &mut Vec<ConfigValidationIssue>) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for c in enabled(cfg) {
        let landing = hops.iter().find(|h| h.name == c.landing);
        let relay = hops.iter().find(|h| h.name == c.relay);
        let Some(landing) = landing.filter(|_| relay.is_some() || c.relay == RELAY_POOL) else {
            if !hops.is_empty() {
                issues.push(missing(c));
            }
            continue;
        };
        match relay {
            Some(r) if same_entry_host(&r.server, &landing.server) => {
                issues.push(looped(c));
                continue;
            }
            Some(r) if udp_transport(&landing.proto) && !relay_carries_udp(&r.proto, r.udp) => issues.push(no_udp(c)),
            None if !pool_ok => {
                issues.push(pool_empty());
                continue;
            }
            _ => {}
        }
        out.push((c.relay.clone(), c.landing.clone()));
    }
    out
}

fn chain_name(relay: &str, landing: &str, taken: &mut HashSet<String>) -> String {
    let relay = if relay == RELAY_POOL { "自动" } else { relay };
    let base = format!("⛓ {relay} → {landing}");
    let mut name = base.clone();
    let mut seq = 2usize;
    while !taken.insert(name.clone()) {
        name = format!("{base} #{seq}");
        seq += 1;
    }
    name
}

pub(super) struct Chained {
    pub proxies: Vec<(String, String)>,
    pub parts: HashSet<String>,
    pub pool: Vec<String>,
}

/// 精简合成模式：按 YAML 片段生成串联节点。
pub(super) fn build_chains(cfg: &CustomConfig, deduped: &[(String, String)], issues: &mut Vec<ConfigValidationIssue>) -> Chained {
    let hops: Vec<Hop> = deduped
        .iter()
        .map(|(n, y)| Hop {
            name: n.clone(),
            server: proxy_field_value(y, "server").unwrap_or_default(),
            proto: proxy_field_value(y, "type").unwrap_or_default(),
            udp: proxy_field_value(y, "udp").map(|v| v.eq_ignore_ascii_case("true")),
        })
        .collect();
    let uses_pool = enabled(cfg).any(|c| c.relay == RELAY_POOL);
    let members = if uses_pool { pool_members(cfg, &hops) } else { Vec::new() };
    let mut taken: HashSet<String> = deduped.iter().map(|(n, _)| n.clone()).collect();
    let mut chained = Chained { proxies: Vec::new(), parts: HashSet::new(), pool: Vec::new() };
    let mut pool_used = false;
    for (relay, landing) in plan(cfg, &hops, !members.is_empty(), issues) {
        let Some((_, yaml)) = deduped.iter().find(|(n, _)| *n == landing) else { continue };
        let name = chain_name(&relay, &landing, &mut taken);
        let renamed = set_proxy_field(yaml, "name", &name, false);
        chained.proxies.push((name, set_proxy_field(&renamed, "dialer-proxy", &relay, true)));
        pool_used |= relay == RELAY_POOL;
        if relay != RELAY_POOL {
            chained.parts.insert(relay);
        }
        chained.parts.insert(landing);
    }
    if pool_used {
        chained.pool = members;
    }
    chained
}

pub(super) fn write_pool_group(out: &mut String, members: &[String]) {
    if members.is_empty() {
        return;
    }
    out.push_str(&format!("  - name: {}\n    type: url-test\n    url: http://www.gstatic.com/generate_204\n    interval: 300\n    tolerance: 80\n    proxies:\n", yaml_str(RELAY_POOL)));
    for m in members {
        out.push_str(&format!("      - {}\n", yaml_str(m)));
    }
}

pub(super) fn write_probe(groups: &mut String, tail: &mut String, names: &[&str], mixed_port: u16) {
    if names.is_empty() {
        return;
    }
    groups.push_str(&format!("  - name: {}\n    type: select\n    proxies:\n      - DIRECT\n", yaml_str(PROBE_GROUP)));
    for n in names {
        groups.push_str(&format!("      - {}\n", yaml_str(n)));
    }
    tail.push_str(&format!(
        "\nlisteners:\n  - name: {PROBE_LISTENER}\n    type: mixed\n    port: {}\n    listen: 127.0.0.1\n    udp: false\n    proxy: {}\n",
        probe_port(mixed_port),
        yaml_str(PROBE_GROUP)
    ));
}

fn key(k: &str) -> Value {
    Value::String(k.to_string())
}

fn get_str<'a>(m: &'a Mapping, k: &str) -> Option<&'a str> {
    m.get(key(k)).and_then(Value::as_str)
}

fn hop_of(v: &Value) -> Option<Hop> {
    let m = v.as_mapping()?;
    let proto = get_str(m, "type").unwrap_or_default();
    if proto.eq_ignore_ascii_case("direct") || proto.eq_ignore_ascii_case("dns") {
        return None;
    }
    Some(Hop {
        name: get_str(m, "name")?.to_string(),
        server: get_str(m, "server").unwrap_or_default().to_string(),
        proto: proto.to_string(),
        udp: m.get(key("udp")).and_then(Value::as_bool),
    })
}

fn provider_names(root: &Mapping) -> Vec<Value> {
    root.get(key("proxy-providers")).and_then(Value::as_mapping).map(|m| m.keys().cloned().collect()).unwrap_or_default()
}

fn push_group(root: &mut Mapping, group: Mapping) {
    if let Some(groups) = root.get_mut(key("proxy-groups")).and_then(Value::as_sequence_mut) {
        groups.push(Value::Mapping(group));
    } else {
        root.insert(key("proxy-groups"), Value::Sequence(vec![Value::Mapping(group)]));
    }
}

fn group(name: &str, kind: &str, proxies: Vec<Value>, providers: Vec<Value>) -> Mapping {
    let mut g = Mapping::new();
    g.insert(key("name"), key(name));
    g.insert(key("type"), key(kind));
    if kind == "url-test" {
        g.insert(key("url"), key("http://www.gstatic.com/generate_204"));
        g.insert(key("interval"), Value::Number(300.into()));
        g.insert(key("tolerance"), Value::Number(80.into()));
    }
    if !proxies.is_empty() {
        g.insert(key("proxies"), Value::Sequence(proxies));
    }
    if !providers.is_empty() {
        g.insert(key("use"), Value::Sequence(providers));
    }
    g
}

/// 保留订阅分组模式：注入跨订阅节点、生成串联节点与择优中转组，返回串联节点名。
pub(super) fn apply_chains_value(root: &mut Mapping, cfg: &CustomConfig, pool: &[InternalProxy], issues: &mut Vec<ConfigValidationIssue>) -> Vec<String> {
    if enabled(cfg).next().is_none() {
        return Vec::new();
    }
    let providers = provider_names(root);
    let Some(seq) = root.get_mut(key("proxies")).and_then(Value::as_sequence_mut) else {
        return Vec::new();
    };
    let mut taken: HashSet<String> = seq.iter().filter_map(hop_of).map(|h| h.name).collect();
    for p in pool.iter().filter(|p| !taken.contains(&p.name)) {
        if let Ok(items) = yaml_serde::from_str::<Vec<Value>>(&p.clash_yaml) {
            seq.extend(items.into_iter().take(1));
        }
    }
    let hops: Vec<Hop> = seq.iter().filter_map(hop_of).collect();
    taken.extend(hops.iter().map(|h| h.name.clone()));
    let members = if enabled(cfg).any(|c| c.relay == RELAY_POOL) { pool_members(cfg, &hops) } else { Vec::new() };
    let need_udp = enabled(cfg).filter(|c| c.relay == RELAY_POOL).any(|c| hops.iter().any(|h| h.name == c.landing && udp_transport(&h.proto)));
    let pool_providers = if need_udp { Vec::new() } else { providers };
    let pool_ok = !members.is_empty() || !pool_providers.is_empty();
    let mut names = Vec::new();
    let mut pool_used = false;
    for (relay, landing) in plan(cfg, &hops, pool_ok, issues) {
        let Some(mut cloned) = seq.iter().find(|v| hop_of(v).is_some_and(|h| h.name == landing)).cloned() else { continue };
        let name = chain_name(&relay, &landing, &mut taken);
        if let Some(m) = cloned.as_mapping_mut() {
            m.insert(key("name"), key(&name));
            m.insert(key("dialer-proxy"), key(&relay));
        }
        pool_used |= relay == RELAY_POOL;
        seq.push(cloned);
        names.push(name);
    }
    if pool_used {
        push_group(root, group(RELAY_POOL, "url-test", members.into_iter().map(Value::String).collect(), pool_providers));
    }
    names
}

/// 保留订阅分组模式：追加出口探针组与回环监听。
pub(super) fn apply_probe_value(root: &mut Mapping, mixed_port: u16) {
    let proxies: Vec<Value> = root
        .get(key("proxies"))
        .and_then(Value::as_sequence)
        .map(|s| s.iter().filter_map(hop_of).map(|h| Value::String(h.name)).collect())
        .unwrap_or_default();
    let providers = provider_names(root);
    if proxies.is_empty() && providers.is_empty() {
        return;
    }
    let members = std::iter::once(key("DIRECT")).chain(proxies).collect();
    push_group(root, group(PROBE_GROUP, "select", members, providers));
    let mut listener = Mapping::new();
    listener.insert(key("name"), key(PROBE_LISTENER));
    listener.insert(key("type"), key("mixed"));
    listener.insert(key("port"), Value::Number(probe_port(mixed_port).into()));
    listener.insert(key("listen"), key("127.0.0.1"));
    listener.insert(key("udp"), Value::Bool(false));
    listener.insert(key("proxy"), key(PROBE_GROUP));
    match root.get_mut(key("listeners")).and_then(Value::as_sequence_mut) {
        Some(list) => {
            list.retain(|l| l.as_mapping().and_then(|m| get_str(m, "name")) != Some(PROBE_LISTENER));
            list.push(Value::Mapping(listener));
        }
        None => {
            root.insert(key("listeners"), Value::Sequence(vec![Value::Mapping(listener)]));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn udp_landing_needs_udp_capable_relay() {
        assert!(udp_transport("Hysteria2") && udp_transport("tuic") && !udp_transport("vless"));
        assert!(relay_carries_udp("ss", Some(true)) && relay_carries_udp("hysteria2", None));
        assert!(!relay_carries_udp("ss", None) && !relay_carries_udp("http", Some(true)));
    }

    use super::super::super::models::ProxyChain;
    use super::super::super::parser::parse_subscription_content;
    use super::super::{compose_clash_yaml, merge::try_merge_clash_yaml};

    fn chain(relay: &str, landing: &str) -> CustomConfig {
        CustomConfig { chains: vec![ProxyChain { relay: relay.into(), landing: landing.into(), enabled: true }], ..CustomConfig::default() }
    }

    fn doc(yaml: &str) -> Value {
        yaml_serde::from_str(yaml).unwrap()
    }

    fn find<'a>(v: &'a Value, list: &str, name: &str) -> Option<&'a Value> {
        v[list].as_sequence()?.iter().find(|p| p["name"].as_str() == Some(name))
    }

    #[test]
    fn landing_from_another_subscription_is_chained_through_relay_pool() {
        let airport = parse_subscription_content(
            "proxies:\n  - {name: HK1, type: ss, server: 203.0.113.1, port: 443, cipher: aes-128-gcm, password: p, udp: true}\n  - {name: HK2, type: vmess, server: 203.0.113.2, port: 443, uuid: u}\n",
        )
        .unwrap();
        let static_ip = parse_subscription_content("198.51.100.8:1080:user:pass\n").unwrap();
        let res = compose_clash_yaml(&chain(RELAY_POOL, &static_ip.proxies[0].name), &airport.proxies, &static_ip.proxies);
        assert!(res.issues.iter().all(|i| !i.code.starts_with("CHAIN")), "{:?}", res.issues);
        let d = doc(&res.yaml);
        let landing = &static_ip.proxies[0].name;
        let chained = find(&d, "proxies", &format!("⛓ 自动 → {landing}")).unwrap();
        assert_eq!(chained["dialer-proxy"].as_str(), Some(RELAY_POOL));
        assert_eq!(chained["username"].as_str(), Some("user"));
        let pool = find(&d, "proxy-groups", RELAY_POOL).unwrap();
        assert_eq!(pool["type"].as_str(), Some("url-test"));
        let members: Vec<&str> = pool["proxies"].as_sequence().unwrap().iter().filter_map(Value::as_str).collect();
        assert_eq!(members, ["HK1", "HK2"]);
        let probe = find(&d, "proxy-groups", PROBE_GROUP).unwrap();
        assert!(probe["proxies"].as_sequence().unwrap().iter().any(|n| n.as_str() == Some(chained["name"].as_str().unwrap())));
        assert_eq!(d["listeners"][0]["port"].as_u64(), Some(u64::from(probe_port(CustomConfig::default().mixed_port))));
        assert_eq!(d["listeners"][0]["listen"].as_str(), Some("127.0.0.1"));
    }

    #[test]
    fn udp_landing_warns_on_tcp_only_relay_and_pool_keeps_udp_relays() {
        let parsed = parse_subscription_content(
            "proxies:\n  - {name: R, type: vmess, server: 203.0.113.1, port: 443, uuid: u}\n  - {name: U, type: ss, server: 203.0.113.3, port: 443, cipher: aes-128-gcm, password: p, udp: true}\n  - {name: L, type: hysteria2, server: 198.51.100.9, port: 443, password: p}\n",
        )
        .unwrap();
        let res = compose_clash_yaml(&chain("R", "L"), &parsed.proxies, &[]);
        assert!(res.issues.iter().any(|i| i.code == "CHAIN_RELAY_NO_UDP"));
        assert!(res.yaml.contains("dialer-proxy: \"R\""));
        let pooled = doc(&compose_clash_yaml(&chain(RELAY_POOL, "L"), &parsed.proxies, &[]).yaml);
        let members = find(&pooled, "proxy-groups", RELAY_POOL).unwrap()["proxies"].as_sequence().unwrap().clone();
        assert_eq!(members, vec![Value::String("U".into())]);
    }

    #[test]
    fn merge_mode_injects_foreign_landing_and_probe_listener() {
        let raw = "proxies:\n  - { name: R, type: ss, server: 203.0.113.1, port: 443, cipher: aes-128-gcm, password: p }\nproxy-groups:\n  - { name: 节点选择, type: select, proxies: [R] }\nrules:\n  - MATCH,节点选择\n";
        let foreign = parse_subscription_content("socks5://u:p@198.51.100.8:1080#静态\n").unwrap();
        let res = try_merge_clash_yaml(raw, &chain("R", "静态"), &foreign.proxies).unwrap();
        let d = doc(&res.yaml);
        assert_eq!(find(&d, "proxies", "⛓ R → 静态").unwrap()["dialer-proxy"].as_str(), Some("R"));
        assert!(find(&d, "proxies", "静态").is_some());
        assert_eq!(find(&d, "proxy-groups", "节点选择").unwrap()["proxies"][0].as_str(), Some("⛓ R → 静态"));
        assert_eq!(find(&d, "proxy-groups", PROBE_GROUP).unwrap()["proxies"].as_sequence().unwrap().len(), 4);
        assert_eq!(d["listeners"][0]["proxy"].as_str(), Some(PROBE_GROUP));
        let missing = try_merge_clash_yaml(raw, &chain("R", "静态"), &[]).unwrap();
        assert!(missing.issues.iter().any(|i| i.code == "CHAIN_NODE_MISSING"));
    }

    #[test]
    fn probe_port_is_fixed_once_chosen() {
        let first = probe_port(7897);
        assert!(probe_candidates(7897).contains(&first));
        assert_eq!(probe_port(60_000), first);
        assert_eq!(probe_candidates(60_000)[0], 50_000);
    }
}
