//! Line picker over the live controller: which selector group drives traffic, its members with
//! last-known delays, switching, and on-demand latency tests.
use super::ipc;
use crate::subscription::{compose::SELECT_GROUP, parser};
use serde::Serialize;
use serde_json::{Map, Value};

const DELAY_URL: &str = "https%3A%2F%2Fwww.gstatic.com%2Fgenerate_204";
/// Below the controller's 3s request timeout so a slow group test still answers.
const DELAY_TIMEOUT_MS: u32 = 2500;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProxyNode {
    pub name: String,
    /// `group` for nested auto / fallback groups, otherwise the protocol (`Vless`, `Shadowsocks`, …).
    pub kind: String,
    /// Last measured delay; `Some(0)` means the last test failed.
    pub delay_ms: Option<u32>,
    pub flag: String,
    pub region: String,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProxyCatalog {
    pub connected: bool,
    pub group: Option<String>,
    /// The group's direct selection (may itself be an auto group).
    pub now: Option<String>,
    /// The concrete proxy traffic currently leaves through.
    pub leaf: Option<String>,
    pub nodes: Vec<ProxyNode>,
}

/// Percent-encodes one path segment (proxy names carry emoji, spaces and CJK).
pub fn encode_segment(raw: &str) -> String {
    raw.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn is_group(entry: &Value) -> bool {
    entry.get("all").is_some_and(Value::is_array)
}

fn last_delay(entry: &Value) -> Option<u32> {
    let hist = entry.get("history")?.as_array()?;
    hist.last()?.get("delay")?.as_u64().map(|d| d.min(u64::from(u32::MAX)) as u32)
}

/// The selector users actually steer: our composed group, else the busiest "proxy / 节点" selector.
fn pick_group(map: &Map<String, Value>) -> Option<String> {
    if map.get(SELECT_GROUP).is_some_and(is_group) {
        return Some(SELECT_GROUP.to_string());
    }
    let mut selectors: Vec<(&String, usize)> = map
        .iter()
        .filter(|(name, e)| {
            name.as_str() != "GLOBAL" && e.get("type").and_then(Value::as_str).is_some_and(|t| t.eq_ignore_ascii_case("selector"))
        })
        .map(|(name, e)| (name, e.get("all").and_then(Value::as_array).map_or(0, Vec::len)))
        .collect();
    selectors.sort_by_key(|(name, size)| {
        let lower = name.to_lowercase();
        let preferred = lower.contains("proxy") || name.contains("节点") || name.contains("选择");
        (!preferred, std::cmp::Reverse(*size), (*name).clone())
    });
    selectors.first().map(|(name, _)| (*name).clone())
}

fn follow_leaf(map: &Map<String, Value>, start: &str) -> Option<String> {
    let mut curr = start.to_string();
    for _ in 0..8 {
        let entry = map.get(&curr)?;
        if !is_group(entry) {
            return Some(curr);
        }
        curr = entry.get("now").and_then(Value::as_str).filter(|s| !s.is_empty())?.to_string();
    }
    None
}

pub fn catalog_from(value: &Value) -> ProxyCatalog {
    let Some(map) = value.get("proxies").and_then(Value::as_object) else {
        return ProxyCatalog { connected: true, ..Default::default() };
    };
    let Some(group) = pick_group(map) else {
        return ProxyCatalog { connected: true, ..Default::default() };
    };
    let entry = &map[&group];
    let now = entry.get("now").and_then(Value::as_str).map(str::to_string);
    let nodes = entry
        .get("all")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|name| !matches!(*name, "DIRECT" | "REJECT" | "REJECT-DROP" | "PASS") && !parser::is_info_node(name))
        .map(|name| {
            let member = map.get(name);
            let group_member = member.is_some_and(is_group);
            let (flag, _) = parser::infer_flag_and_city(name, "");
            ProxyNode {
                name: name.to_string(),
                kind: if group_member {
                    "group".into()
                } else {
                    member.and_then(|m| m.get("type")).and_then(Value::as_str).unwrap_or("Proxy").to_string()
                },
                delay_ms: member.and_then(last_delay),
                region: if group_member { String::new() } else { parser::region_label(&flag).to_string() },
                flag,
            }
        })
        .collect();
    ProxyCatalog { connected: true, leaf: follow_leaf(map, &group), group: Some(group), now, nodes }
}

pub async fn catalog() -> ProxyCatalog {
    match ipc::get_typed::<Value>("/proxies").await {
        Ok((value, _)) => catalog_from(&value),
        Err(_) => ProxyCatalog::default(),
    }
}

/// Switches the group and drops connections still pinned to the previous line.
pub async fn select(group: &str, name: &str) -> Result<ProxyCatalog, String> {
    let current = catalog().await;
    if current.group.as_deref() != Some(group) || !current.nodes.iter().any(|n| n.name == name) {
        return Err("线路列表已变化，请重新打开后再选择".into());
    }
    let body = serde_json::json!({ "name": name }).to_string();
    ipc::send_json(hyper::Method::PUT, &format!("/proxies/{}", encode_segment(group)), bytes::Bytes::from(body)).await?;
    let _ = ipc::send_json(hyper::Method::DELETE, "/connections", bytes::Bytes::new()).await;
    Ok(catalog().await)
}

/// Tests every member concurrently; results land in each proxy's history.
pub async fn test_group(group: &str) -> ProxyCatalog {
    let path = format!("/group/{}/delay?url={DELAY_URL}&timeout={DELAY_TIMEOUT_MS}", encode_segment(group));
    let _ = ipc::get_typed::<Value>(&path).await;
    catalog().await
}

/// One delay sample through `name` (the HUD latency tile in subscription mode).
pub async fn delay_of(name: &str) -> Option<f64> {
    let path = format!("/proxies/{}/delay?url={DELAY_URL}&timeout={DELAY_TIMEOUT_MS}", encode_segment(name));
    let (value, _) = ipc::get_typed::<Value>(&path).await.ok()?;
    value.get("delay").and_then(Value::as_f64).filter(|d| *d > 0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_names_as_single_path_segments() {
        assert_eq!(encode_segment("🚀 节点选择"), "%F0%9F%9A%80%20%E8%8A%82%E7%82%B9%E9%80%89%E6%8B%A9");
        assert_eq!(encode_segment("a/b?c"), "a%2Fb%3Fc");
    }

    #[test]
    fn catalog_prefers_composed_group_and_resolves_leaf_through_auto() {
        let v = serde_json::json!({ "proxies": {
            "GLOBAL": { "type": "Selector", "now": "🚀 节点选择", "all": ["🚀 节点选择", "DIRECT"] },
            "Other": { "type": "Selector", "now": "A", "all": ["A", "B", "C"] },
            "🚀 节点选择": { "type": "Selector", "now": "⚡ 自动测速", "all": ["⚡ 自动测速", "DIRECT", "🇯🇵 东京 01", "剩余流量：1 GB"] },
            "⚡ 自动测速": { "type": "URLTest", "now": "🇯🇵 东京 01", "all": ["🇯🇵 东京 01"] },
            "🇯🇵 东京 01": { "type": "Vless", "history": [{ "delay": 0 }, { "delay": 87 }] }
        }});
        let c = catalog_from(&v);
        assert_eq!(c.group.as_deref(), Some("🚀 节点选择"));
        assert_eq!(c.leaf.as_deref(), Some("🇯🇵 东京 01"));
        assert_eq!(c.nodes.len(), 2, "DIRECT and provider info entries are hidden");
        assert_eq!((c.nodes[0].kind.as_str(), c.nodes[0].region.as_str()), ("group", ""));
        assert_eq!((c.nodes[1].delay_ms, c.nodes[1].region.as_str()), (Some(87), "日本"));
    }

    #[test]
    fn foreign_configs_fall_back_to_the_largest_named_selector() {
        let v = serde_json::json!({ "proxies": {
            "Small": { "type": "Selector", "now": "A", "all": ["A"] },
            "Proxy": { "type": "Selector", "now": "B", "all": ["A", "B"] },
            "A": { "type": "Trojan" }, "B": { "type": "Trojan", "history": [] }
        }});
        let c = catalog_from(&v);
        assert_eq!((c.group.as_deref(), c.leaf.as_deref()), (Some("Proxy"), Some("B")));
        assert_eq!(c.nodes[1].delay_ms, None);
        assert_eq!(catalog_from(&serde_json::json!({})).group, None);
    }
}
