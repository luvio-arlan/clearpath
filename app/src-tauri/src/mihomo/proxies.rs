use super::ipc;
use crate::subscription::{compose::{PROBE_GROUP, SELECT_GROUP}, parser};
use serde::{de::IgnoredAny, Deserialize, Serialize};
use serde_json::{value::RawValue, Value};
use std::borrow::Cow;
use std::cell::OnceCell;
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use std::sync::atomic::{AtomicI64, Ordering};

const DELAY_URL: &str = "http%3A%2F%2Fcp.cloudflare.com%2Fgenerate_204";
const GROUP_DELAY_TIMEOUT_MS: u32 = 5000;
const SINGLE_DELAY_TIMEOUT_MS: u32 = 5000;
const GROUP_HTTP_TIMEOUT: Duration = Duration::from_secs(12);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProxyNode {
    pub name: String,
    pub kind: String,
    pub delay_ms: Option<u32>,
    pub flag: String,
    pub region: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProxyGroup {
    pub name: String,
    pub kind: String,
    pub now: Option<String>,
    pub leaf: Option<String>,
    pub selectable: bool,
    pub nodes: Vec<ProxyNode>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProxyCatalog {
    pub connected: bool,
    pub group: Option<String>,
    pub now: Option<String>,
    pub leaf: Option<String>,
    pub groups: Vec<ProxyGroup>,
}

pub fn encode_segment(raw: &str) -> String {
    raw.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

// 只保存组和显示字段，历史借用响应字节。相同线路出现在多个组时只解析一次历史。
type CatalogMap<'a> = HashMap<String, CatalogEntry<'a>>;

#[derive(Deserialize)]
struct Member<'a>(#[serde(borrow)] Cow<'a, str>);

#[derive(Default, Deserialize)]
struct CatalogEntry<'a> {
    #[serde(rename = "type")]
    kind: Option<String>,
    #[serde(borrow)]
    all: Option<Vec<Option<Member<'a>>>>,
    now: Option<String>,
    #[serde(borrow)]
    history: Option<&'a RawValue>,
    #[serde(skip)]
    delay: OnceCell<Option<u32>>,
    #[serde(skip)]
    flag: OnceCell<Option<String>>,
}

impl CatalogEntry<'_> {
    fn is_selector(&self) -> bool {
        self.kind.as_deref().is_some_and(|t| t.eq_ignore_ascii_case("selector"))
    }

    fn members(&self) -> impl Iterator<Item = &str> {
        self.all.iter().flatten().flatten().map(|m| m.0.as_ref())
    }

    fn last_delay(&self, window: DelayWindow) -> Option<u32> {
        *self.delay.get_or_init(|| {
            let history = serde_json::from_str(self.history?.get()).ok()?;
            window.last_in(&history)
        })
    }

    fn legacy(entry: &Value, window: DelayWindow) -> Self {
        let text = |v: &Value| v.as_str().map(str::to_owned);
        Self {
            kind: entry.get("type").and_then(text),
            now: entry.get("now").and_then(text),
            // 非字符串成员不展示，但仍计入主组选择时的原始长度。
            all: entry.get("all").and_then(Value::as_array).map(|a| {
                a.iter().map(|v| text(v).map(|s| Member(Cow::Owned(s)))).collect()
            }),
            delay: OnceCell::from(window.last_delay(entry)),
            ..Default::default()
        }
    }
}

fn legacy_map(value: &Value, window: DelayWindow) -> CatalogMap<'static> {
    value.get("proxies").and_then(Value::as_object).into_iter().flatten()
        .map(|(name, entry)| (name.clone(), CatalogEntry::legacy(entry, window)))
        .collect()
}

fn catalog_map(data: &[u8], window: DelayWindow) -> serde_json::Result<CatalogMap<'_>> {
    #[derive(Deserialize)]
    struct Index<'a> {
        #[serde(borrow)]
        proxies: HashMap<String, &'a RawValue>,
    }
    if data.iter().find(|c| !c.is_ascii_whitespace()) != Some(&b'{') {
        return serde_json::from_slice::<IgnoredAny>(data).map(|_| HashMap::new());
    }
    let Ok(index) = serde_json::from_slice::<Index<'_>>(data) else {
        return serde_json::from_slice(data).map(|value| legacy_map(&value, window));
    };
    // 同名线路只保留末项。旧控制器字段类型不一致时仅回退解析这一条。
    index.proxies.into_iter().map(|(name, raw)| {
        if !raw.get().starts_with('{') {
            return Ok((name, CatalogEntry::default()));
        }
        let entry = match serde_json::from_str(raw.get()) {
            Ok(entry) => entry,
            Err(_) => CatalogEntry::legacy(&serde_json::from_str(raw.get())?, window),
        };
        Ok((name, entry))
    }).collect()
}

/// 单次 URL 测试易被偶发握手/抖动拉高（如 220ms 线路偶尔测出 400ms+），
/// 取最近若干次成功样本的中位数；最新一次失败时如实返回 0。
const DELAY_WINDOW: usize = 3;
const DELAY_TTL_MS: i64 = 180_000;
static NETWORK_SINCE: AtomicI64 = AtomicI64::new(0);

pub(crate) fn network_changed(now: i64) {
    NETWORK_SINCE.store(now, Ordering::Release);
}

#[derive(Clone, Copy)]
struct DelayWindow {
    now: i64,
    since: i64,
}

impl DelayWindow {
    fn current() -> Self {
        Self { now: crate::clock::now_ms(), since: NETWORK_SINCE.load(Ordering::Acquire) }
    }

    fn sample(self, entry: &Value) -> Option<u32> {
        // 兼容未提供时间戳的旧内核。带时间戳的记录必须来自当前网络且仍然有效。
        if let Some(time) = entry.get("time") {
            let at = crate::clock::millis(crate::clock::parse(time.as_str()?)?);
            if (self.since <= self.now && at < self.since) || !crate::clock::is_fresh(self.now, at, DELAY_TTL_MS) {
                return None;
            }
        }
        entry.get("delay")?.as_u64().map(|d| d.min(u64::from(u32::MAX)) as u32)
    }

    fn last_delay(self, entry: &Value) -> Option<u32> {
        self.last_in(entry.get("history")?)
    }

    fn last_in(self, history: &Value) -> Option<u32> {
        let mut history = history.as_array()?.iter().rev();
        let latest = self.sample(history.next()?)?;
        if latest == 0 {
            return Some(0);
        }
        let mut recent = [latest; DELAY_WINDOW];
        let mut count = 1;
        for sample in history.filter_map(|h| self.sample(h)).filter(|d| *d > 0).take(DELAY_WINDOW - 1) {
            recent[count] = sample;
            count += 1;
        }
        recent[..count].sort_unstable();
        Some(recent[(count - 1) / 2])
    }
}

fn pick_group(map: &CatalogMap) -> Option<String> {
    if map.get(SELECT_GROUP).is_some_and(|e| e.all.is_some()) {
        return Some(SELECT_GROUP.to_string());
    }
    preferred_group(map.iter().filter_map(|(name, entry)| {
        let members = entry.all.as_ref()?;
        entry.is_selector().then_some((name.as_str(), members.len()))
    }))
}

fn preferred_group<'a>(groups: impl Iterator<Item = (&'a str, usize)>) -> Option<String> {
    groups
        .filter(|&(name, _)| name != "GLOBAL" && name != PROBE_GROUP)
        .min_by_key(|&(name, size)| {
            let preferred = name.to_ascii_lowercase().contains("proxy") || name.contains("节点") || name.contains("选择");
            (!preferred, std::cmp::Reverse(size), name)
        })
        .map(|(name, _)| name.to_owned())
}

fn follow_leaf(map: &CatalogMap, start: &str) -> Option<String> {
    follow_path(start, |name| {
        let node = map.get(name)?;
        Some((node.all.is_some(), node.now.as_deref()))
    })
}

fn follow_path<'a>(mut current: &'a str, lookup: impl Fn(&str) -> Option<(bool, Option<&'a str>)>) -> Option<String> {
    // 查找只读，循环与过深嵌套都会在同一上限内停止。
    for _ in 0..8 {
        let (group, now) = lookup(current)?;
        if !group {
            return Some(current.to_owned());
        }
        current = now.filter(|s| !s.is_empty())?;
    }
    None
}

fn build_group_nodes(map: &CatalogMap, entry: &CatalogEntry, include_direct: bool, window: DelayWindow) -> Vec<ProxyNode> {
    let mut nodes = Vec::with_capacity(entry.all.as_ref().map_or(0, Vec::len));
    for name in entry.members() {
        if matches!(name, "REJECT" | "REJECT-DROP" | "PASS" | "COMPATIBLE" | "DIRECT-V4") {
            continue;
        }
        if name == "DIRECT" {
            if include_direct {
                nodes.push(ProxyNode {
                    name: name.to_string(),
                    kind: "direct".into(),
                    delay_ms: None,
                    flag: "🔗".into(),
                    region: String::new(),
                });
            }
            continue;
        }
        let member = map.get(name);
        let infer = || (!parser::is_info_node(name)).then(|| parser::infer_flag_and_city(name, "").0);
        let flag = match member {
            Some(m) => m.flag.get_or_init(infer).clone(),
            None => infer(),
        };
        let Some(flag) = flag else { continue };
        let group_member = member.is_some_and(|e| e.all.is_some());
        nodes.push(ProxyNode {
            name: name.to_string(),
            kind: if group_member {
                "group".into()
            } else {
                member.and_then(|m| m.kind.as_deref()).unwrap_or("Proxy").to_string()
            },
            delay_ms: member.and_then(|m| m.last_delay(window)),
            region: if group_member { String::new() } else { parser::region_label(&flag).to_string() },
            flag,
        });
    }
    nodes.shrink_to_fit();
    nodes
}

fn build_group(map: &CatalogMap, name: &str, primary: bool, window: DelayWindow) -> Option<ProxyGroup> {
    let entry = map.get(name)?;
    entry.all.as_ref()?;
    let kind = entry.kind.as_deref().unwrap_or("Selector").to_string();
    let now = entry.now.clone();
    let leaf = follow_leaf(map, name);
    let nodes = build_group_nodes(map, entry, !primary, window);
    Some(ProxyGroup {
        name: name.to_string(),
        selectable: entry.is_selector(),
        kind,
        now,
        leaf,
        nodes,
    })
}

fn ordered_selector_names(map: &CatalogMap, primary: &str) -> Vec<String> {
    let mut out = vec![primary.to_string()];
    let mut seen = HashSet::from([primary.to_string(), "GLOBAL".to_string(), PROBE_GROUP.to_string()]);
    if let Some(global_all) = map.get("GLOBAL") {
        for name in global_all.members() {
            if !seen.contains(name) && map.get(name).is_some_and(CatalogEntry::is_selector) {
                seen.insert(name.to_string());
                out.push(name.to_string());
            }
        }
    }
    let mut rest: Vec<String> = map
        .iter()
        .filter(|(name, e)| !seen.contains(name.as_str()) && e.is_selector())
        .map(|(name, _)| name.clone())
        .collect();
    rest.sort();
    out.extend(rest);
    out
}

fn catalog_from_bytes(data: &[u8]) -> serde_json::Result<ProxyCatalog> {
    let window = DelayWindow::current();
    Ok(build_catalog(&catalog_map(data, window)?, window))
}

fn build_catalog(map: &CatalogMap, window: DelayWindow) -> ProxyCatalog {
    let Some(group) = pick_group(map) else {
        return ProxyCatalog { connected: true, ..Default::default() };
    };
    let groups: Vec<ProxyGroup> = ordered_selector_names(map, &group)
        .into_iter()
        .enumerate()
        .filter_map(|(i, name)| build_group(map, &name, i == 0, window))
        .collect();
    let primary = groups.first();
    let now = primary.and_then(|g| g.now.clone());
    let leaf = primary.and_then(|g| g.leaf.clone());
    ProxyCatalog { connected: true, leaf, group: Some(group), now, groups }
}

/// 后台轮询只需要当前出站。跳过其他策略组的成员展开、地区识别与延迟计算。
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct ActiveRoute {
    pub connected: bool,
    pub now: Option<String>,
    pub leaf: Option<String>,
    pub delay_ms: Option<u32>,
}

fn route_from(value: &Value) -> ActiveRoute {
    let empty = ActiveRoute { connected: true, ..Default::default() };
    let window = DelayWindow::current();
    let map = legacy_map(value, window);
    let Some(group) = pick_group(&map) else { return empty };
    let now = map.get(&group).and_then(|entry| entry.now.clone());
    let leaf = follow_leaf(&map, &group);
    let delay_ms = leaf.as_ref().and_then(|n| map.get(n)).and_then(|node| node.last_delay(window));
    ActiveRoute { connected: true, now, leaf, delay_ms }
}

/// 组需要反复查找，叶子只查一次，分开存放避免为每条线路建立完整的散列表项。
/// 普通名称与历史直接借用响应，含转义的名称由 Cow 持有。
#[derive(Deserialize)]
struct RouteIndex<'a> {
    #[serde(borrow)]
    proxies: RouteMap<'a>,
}

#[derive(Default)]
struct RouteMap<'a> {
    groups: HashMap<Cow<'a, str>, RouteGroup>,
    leaves: Vec<(Cow<'a, str>, Option<&'a RawValue>)>,
}

struct RouteGroup {
    selector: bool,
    size: usize,
    now: Option<String>,
}

#[derive(Deserialize)]
struct RouteNode<'a> {
    #[serde(rename = "type", default, borrow)]
    kind: Cow<'a, str>,
    all: Option<Vec<IgnoredAny>>,
    now: Option<String>,
    #[serde(borrow)]
    history: Option<&'a RawValue>,
}

impl<'de: 'a, 'a> Deserialize<'de> for RouteMap<'a> {
    fn deserialize<D: serde::Deserializer<'de>>(decoder: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        struct Name<'a>(#[serde(borrow)] Cow<'a, str>);
        struct Routes;
        impl<'de> serde::de::Visitor<'de> for Routes {
            type Value = RouteMap<'de>;
            fn expecting(&self, fmt: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                fmt.write_str("线路目录")
            }
            fn visit_map<M: serde::de::MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
                let mut routes = RouteMap::default();
                while let Some((Name(name), entry)) = map.next_entry::<Name<'_>, RouteNode<'_>>()? {
                    if let Some(members) = entry.all {
                        routes.groups.insert(name, RouteGroup {
                            selector: entry.kind.eq_ignore_ascii_case("selector"),
                            size: members.len(),
                            now: entry.now,
                        });
                    } else {
                        // 与 JSON 对象一致，同名线路以最后一项为准。
                        routes.groups.remove(name.as_ref());
                        routes.leaves.push((name, entry.history));
                    }
                }
                Ok(routes)
            }
        }
        decoder.deserialize_map(Routes)
    }
}

fn route_from_bytes(data: &[u8]) -> serde_json::Result<ActiveRoute> {
    let Ok(RouteIndex { proxies: map }) = serde_json::from_slice::<RouteIndex<'_>>(data) else {
        // 兼容旧控制器的异构字段。损坏的 JSON 仍由 IPC 层判为失败并重新发现控制器。
        return serde_json::from_slice::<Value>(data).map(|value| route_from(&value));
    };
    let group = if map.groups.contains_key(SELECT_GROUP) {
        Some(SELECT_GROUP.to_owned())
    } else {
        preferred_group(map.groups.iter().filter_map(|(name, group)| {
            group.selector.then_some((name.as_ref(), group.size))
        }))
    };
    let Some(group) = group else {
        return Ok(ActiveRoute { connected: true, ..Default::default() });
    };
    let now = map.groups.get(group.as_str()).and_then(|node| node.now.clone());
    let target = follow_path(&group, |name| {
        let group = map.groups.get(name);
        Some((group.is_some(), group.and_then(|node| node.now.as_deref())))
    });
    let entry = target.as_deref().and_then(|name| map.leaves.iter().rev().find(|(key, _)| key == name));
    let leaf = entry.and(target);
    let history = entry.and_then(|(_, history)| *history);
    let delay_ms = match history {
        Some(raw) => DelayWindow::current().last_in(&serde_json::from_str(raw.get())?),
        None => None,
    };
    Ok(ActiveRoute { connected: true, now, leaf, delay_ms })
}

pub(crate) async fn active_route() -> ActiveRoute {
    match ipc::get_decoded("/proxies", ipc::DEFAULT_REQ_TIMEOUT, route_from_bytes).await {
        Ok((route, _)) => route,
        Err(_) => ActiveRoute::default(),
    }
}

pub async fn catalog() -> ProxyCatalog {
    match ipc::get_decoded("/proxies", ipc::DEFAULT_REQ_TIMEOUT, catalog_from_bytes).await {
        Ok((catalog, _)) => catalog,
        Err(_) => ProxyCatalog::default(),
    }
}

fn global_target(map: &CatalogMap) -> Option<String> {
    let primary = pick_group(map)?;
    let global = map.get("GLOBAL").filter(|e| e.is_selector())?;
    (global.now.as_ref() != Some(&primary) && global.members().any(|name| name == primary)).then_some(primary)
}

pub async fn sync_global_to_primary() {
    let target = |data: &[u8]| catalog_map(data, DelayWindow::current()).map(|map| global_target(&map));
    if let Ok((Some(primary), _)) = ipc::get_decoded("/proxies", ipc::DEFAULT_REQ_TIMEOUT, target).await {
        let body = serde_json::json!({ "name": primary }).to_string();
        let _ = ipc::send_json(hyper::Method::PUT, "/proxies/GLOBAL", bytes::Bytes::from(body)).await;
    }
}

pub async fn select(group: &str, name: &str) -> Result<Vec<String>, String> {
    let scope = super::connections::Cleanup::Group(group);
    let (current, ids) = tokio::join!(catalog(), super::connections::snapshot_ids(scope));
    let target = current
        .groups
        .iter()
        .find(|g| g.name == group && g.selectable)
        .filter(|g| g.nodes.iter().any(|n| n.name == name))
        .ok_or("线路列表已变化，请重新打开后再选择")?;
    if target.now.as_deref() == Some(name) {
        return Ok(Vec::new());
    }
    let body = serde_json::json!({ "name": name }).to_string();
    ipc::send_json(hyper::Method::PUT, &format!("/proxies/{}", encode_segment(group)), bytes::Bytes::from(body)).await?;
    Ok(ids)
}

fn retry_zero_targets(cat: &ProxyCatalog, group: &str) -> Vec<String> {
    let Some(g) = cat.groups.iter().find(|g| g.name == group) else {
        return Vec::new();
    };
    let zeros: Vec<String> = g
        .nodes
        .iter()
        .filter(|n| n.kind != "group" && n.kind != "direct" && n.delay_ms == Some(0))
        .map(|n| n.name.clone())
        .collect();
    if zeros.len() <= 2 {
        return zeros;
    }
    g.leaf
        .as_ref()
        .filter(|leaf| zeros.iter().any(|z| z == *leaf))
        .cloned()
        .into_iter()
        .collect()
}

pub async fn test_group(group: &str) -> Result<ProxyCatalog, String> {
    let path = format!("/group/{}/delay?url={DELAY_URL}&timeout={GROUP_DELAY_TIMEOUT_MS}", encode_segment(group));
    ipc::get_typed_with_timeout::<Value>(&path, GROUP_HTTP_TIMEOUT).await
        .map_err(|_| "测速失败，延迟仍为上次记录")?;
    let first = catalog().await;
    let retries = retry_zero_targets(&first, group);
    match retries.as_slice() {
        [] => return checked_catalog(first, group),
        [one] => { delay_of(one).await; }
        [one, two, ..] => { tokio::join!(delay_of(one), delay_of(two)); }
    }
    checked_catalog(catalog().await, group)
}

fn checked_catalog(catalog: ProxyCatalog, group: &str) -> Result<ProxyCatalog, String> {
    if catalog.groups.iter().any(|g| g.name == group) {
        Ok(catalog)
    } else {
        Err("无法读取该策略组的测速结果，请刷新线路".into())
    }
}

pub async fn delay_of(name: &str) -> Option<f64> {
    let path = format!("/proxies/{}/delay?url={DELAY_URL}&timeout={SINGLE_DELAY_TIMEOUT_MS}", encode_segment(name));
    let (value, _) = ipc::get_typed_with_timeout::<Value>(&path, Duration::from_secs(7)).await.ok()?;
    value.get("delay").and_then(Value::as_f64).filter(|d| *d > 0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn catalog_from(value: &Value) -> ProxyCatalog {
        let window = DelayWindow::current();
        build_catalog(&legacy_map(value, window), window)
    }


    #[test]
    fn missing_group_cannot_confirm_a_test() {
        assert!(checked_catalog(ProxyCatalog::default(), "main").is_err());
    }

    #[test]
    fn encodes_names_as_single_path_segments() {
        assert_eq!(encode_segment("🚀 节点选择"), "%F0%9F%9A%80%20%E8%8A%82%E7%82%B9%E9%80%89%E6%8B%A9");
        assert_eq!(encode_segment("a/b?c"), "a%2Fb%3Fc");
    }

    #[test]
    fn catalog_prefers_composed_group_and_lists_all_selectors_in_yaml_order() {
        let v = serde_json::json!({ "proxies": {
            "GLOBAL": { "type": "Selector", "now": "🚀 节点选择", "all": ["🚀 节点选择", "🤖 AI 专用", "🎬 流媒体", "DIRECT"] },
            "🤖 AI 专用": { "type": "Selector", "now": "🇺🇸 LA-01", "all": ["🇺🇸 LA-01", "DIRECT"] },
            "🎬 流媒体": { "type": "Selector", "now": "🇯🇵 东京 01", "all": ["🇯🇵 东京 01", "DIRECT"] },
            "🚀 节点选择": { "type": "Selector", "now": "⚡ 自动测速", "all": ["⚡ 自动测速", "DIRECT", "🇯🇵 东京 01", "剩余流量：1 GB"] },
            "⚡ 自动测速": { "type": "URLTest", "now": "🇯🇵 东京 01", "all": ["🇯🇵 东京 01"] },
            "🇯🇵 东京 01": { "type": "Vless", "history": [{ "delay": 0 }, { "delay": 87 }] },
            "🇺🇸 LA-01": { "type": "Vless", "history": [{ "delay": 140 }] }
        }});
        let c = catalog_from(&v);
        let route = route_from(&v);
        assert_eq!((&route.leaf, &route.now, route.connected), (&c.leaf, &c.now, c.connected));
        assert_eq!(c.group.as_deref(), Some("🚀 节点选择"));
        assert_eq!(c.leaf.as_deref(), Some("🇯🇵 东京 01"));
        assert_eq!(route.delay_ms, Some(87));
        assert_eq!(c.groups[0].nodes.len(), 2, "DIRECT and provider info entries are hidden in primary group");
        assert_eq!((c.groups[0].nodes[0].kind.as_str(), c.groups[0].nodes[0].region.as_str()), ("group", ""));
        assert_eq!((c.groups[0].nodes[1].delay_ms, c.groups[0].nodes[1].region.as_str()), (Some(87), "日本"));
        let names: Vec<&str> = c.groups.iter().map(|g| g.name.as_str()).collect();
        assert_eq!(names, ["🚀 节点选择", "🤖 AI 专用", "🎬 流媒体"]);
        assert!(c.groups[1].nodes.iter().any(|n| n.name == "DIRECT" && n.kind == "direct"));
    }

    #[test]
    fn delay_ignores_a_single_spike_but_reports_fresh_failures() {
        let now = crate::clock::millis(crate::clock::parse("2026-12-14T10:00:35+08:00").unwrap());
        let last_delay = |v: &Value| DelayWindow { now, since: 0 }.last_delay(v);
        let at = |s: u32| format!("2026-12-14T10:00:{s:02}.123456789+08:00");
        let entry = |hist: &[(u32, u32)]| {
            serde_json::json!({ "history": hist.iter().map(|(s, d)| serde_json::json!({ "time": at(*s), "delay": d })).collect::<Vec<_>>() })
        };
        assert_eq!(last_delay(&entry(&[(0, 220), (15, 222), (30, 431)])), Some(222), "one spike is smoothed out");
        assert_eq!(last_delay(&entry(&[(0, 220), (15, 433), (30, 431)])), Some(431), "a sustained rise shows up");
        assert_eq!(last_delay(&entry(&[(15, 222), (30, 431)])), Some(222), "two samples keep the lower one");
        assert_eq!(last_delay(&entry(&[(0, 220), (15, 0), (30, 230)])), Some(220), "older timeouts are skipped");
        assert_eq!(last_delay(&entry(&[(15, 222), (30, 0)])), Some(0), "a fresh timeout is never hidden");
        let stale = serde_json::json!({ "history": [
            { "time": "2026-12-14T09:00:00+08:00", "delay": 90 },
            { "time": "2026-12-14T09:00:15+08:00", "delay": 95 },
            { "time": "2026-12-14T10:00:00+08:00", "delay": 300 }
        ]});
        let changed = DelayWindow { now, since: now - 10_000 };
        assert_eq!(changed.last_delay(&entry(&[(0, 12), (15, 20), (30, 210)])), Some(210));
        assert_eq!(changed.last_delay(&entry(&[(15, 0)])), None);
        assert_eq!(last_delay(&entry(&[(36, 80)])), None);
        assert_eq!(DelayWindow { now: now + DELAY_TTL_MS, since: 0 }.last_delay(&entry(&[(30, 18)])), None);
        assert_eq!(last_delay(&stale), Some(300), "samples older than the window are ignored");
    }

    #[test]
    fn background_route_and_picker_agree_on_large_nested_groups() {
        let names: Vec<_> = (0..5_000).map(|i| format!("Line-{i}")).collect();
        let mut map = serde_json::Map::new();
        for name in &names {
            map.insert(name.clone(), serde_json::json!({"type":"Vless","history":[{"delay":83}]}));
        }
        map.insert(SELECT_GROUP.into(), serde_json::json!({"type":"Selector","now":"auto","all":["auto"]}));
        map.insert("auto".into(), serde_json::json!({"type":"URLTest","now":names.last(),"all":names}));
        map.insert("backup".into(), serde_json::json!({"type":"Selector","now":names.first(),"all":names}));
        let value = serde_json::json!({"proxies":map});
        let body = serde_json::to_vec(&value).unwrap();
        {
            let index: RouteIndex<'_> = serde_json::from_slice(&body).unwrap();
            assert_eq!(index.proxies.groups["auto"].size, 5_000);
            assert_eq!(index.proxies.groups.len(), 3);
            assert_eq!(index.proxies.leaves.len(), 5_000);
            let (name, history) = &index.proxies.leaves[0];
            assert!(matches!(name, Cow::Borrowed(_)));
            let history = history.unwrap().get();
            assert!(body.as_ptr_range().contains(&history.as_ptr()));
        }
        let route = route_from_bytes(&body).unwrap();
        assert_eq!(route, route_from(&value));
        let picker = catalog_from(&value);
        assert_eq!(catalog_from_bytes(&body).unwrap(), picker);
        assert_eq!(picker.groups[1].nodes.len(), 5_000);
        let json = serde_json::to_value(&picker).unwrap();
        assert!(json.get("nodes").is_none(), "never transmit primary nodes twice");
        assert_eq!(json["groups"][1]["nodes"].as_array().unwrap().len(), 5_000);
        assert_eq!((&route.now, &route.leaf), (&picker.now, &picker.leaf));
        assert_eq!(route.leaf, Some("Line-4999".into()));
        assert_eq!(route.delay_ms, Some(83));
    }

    #[test]
    fn route_polling_preserves_foreign_groups_cycles_and_legacy_fields() {
        for value in [
            serde_json::json!({"proxies": {
                "GLOBAL": {"type":"Selector","now":"other","all":[1,2,3]},
                "Proxy B": {"type":"Selector","now":"other","all":["other","other"]},
                "Proxy A": {"type":"seLectOr","now":"A\"B","all":["A\"B","other"]},
                "A\"B": {"history":[{"delay":75},{"delay":0}]},
                "other": {"history":[{"delay":20}]}
            }}),
            serde_json::json!({"proxies":{
                "group":{"type":"Selector","now":"loop","all":["loop"]},
                "loop":{"type":"URLTest","now":"group","all":["group"]}
            }}),
            serde_json::json!({"proxies":{
                "group":{"type":"Selector","now":"node","all":["node"]},
                "node":{"history":[{"delay":10},{"delay":80},{"delay":30}]},
                "legacy":{"all":false}
            }}),
            serde_json::json!({"proxies":{"group":{"type":"Selector","now":"missing","all":[]}}}),
            serde_json::json!({"proxies":{}}),
            serde_json::json!({}),
        ] {
            let response = serde_json::to_vec(&value).unwrap();
            assert_eq!(route_from_bytes(&response).unwrap(), route_from(&value));
            assert_eq!(catalog_from_bytes(&response).unwrap(), catalog_from(&value));
        }
        assert!(route_from_bytes(br#"{"proxies":{"broken":"#).is_err());
        assert!(catalog_from_bytes(br#"{"proxies":{"broken":"#).is_err());
    }

    #[test]
    fn last_duplicate_definition_wins_when_a_node_changes_kind() {
        for repeated in [
            r#""A":{"all":["B"],"now":"B"},"A":{"history":[{"delay":5}]}"#,
            r#""A":{"history":[{"delay":5}]},"A":{"all":["B"],"now":"B"}"#,
            r#""A":{"history":[{"delay":5}]},"A":{"history":[{"delay":12}]}"#,
        ] {
            let data = format!(
                r#"{{"proxies":{{"Proxy":{{"type":"Selector","all":["A"],"now":"A"}},"B":{{}},{repeated}}}}}"#
            );
            let original = serde_json::from_str(&data).unwrap();
            assert_eq!(route_from_bytes(data.as_bytes()).unwrap(), route_from(&original));
            assert_eq!(catalog_from_bytes(data.as_bytes()).unwrap(), catalog_from(&original));
        }
    }

    #[test]
    fn catalog_keeps_mixed_members_and_global_sync_uses_the_last_definition() {
        let data = br#"{"proxies":{
            "GLOBAL":{"type":"Selector","now":"Proxy B","all":["Proxy B",2,"Proxy A"]},
            "Proxy A":{"type":"Selector","all":["bad","node"]},
            "Proxy B":{"type":"Selector","now":"node","all":[false,"node","bad","node"]},
            "node":{"type":23,"history":[{"delay":21}],"history":[{"delay":5}]},
            "bad":["Selector",["node"]]
        }}"#;
        let value = serde_json::from_slice(data).unwrap();
        let picker = catalog_from_bytes(data).unwrap();
        assert_eq!(picker, catalog_from(&value));
        assert_eq!(picker.group.as_deref(), Some("Proxy B"));
        assert_eq!(picker.groups[0].nodes.len(), 3);
        assert_eq!(picker.groups[0].nodes[0].delay_ms, Some(5));
        assert_eq!(picker.groups[0].nodes[1].kind, "Proxy");
        assert_eq!(picker.groups[0].nodes[2], picker.groups[0].nodes[0]);
        assert!(global_target(&catalog_map(data, DelayWindow::current()).unwrap()).is_none());
        for (global, target) in [
            (r#"{"type":"Selector","all":["Proxy"]}"#, Some("Proxy")),
            (r#"{"type":"Selector","all":["missing"]}"#, None),
            (r#"{"type":"URLTest","all":["Proxy"]}"#, None),
            (r#"{"type":"Selector","all":["Proxy"],"now":"Proxy"}"#, None),
        ] {
            let body = format!(r#"{{"proxies":{{
                "GLOBAL":{{}}, "GLOBAL":{global},
                "Proxy":{{"type":"Selector","all":["node"]}},
                "node":{{"history":[{{"delay":21}}]}}
            }}}}"#);
            let map = catalog_map(body.as_bytes(), DelayWindow::current()).unwrap();
            assert_eq!(global_target(&map).as_deref(), target);
            assert!(map["node"].delay.get().is_none(), "GLOBAL 同步不需要解码历史");
        }
    }

    #[test]
    fn foreign_configs_fall_back_to_the_largest_named_selector() {
        let v = serde_json::json!({ "proxies": {
            "Small": { "type": "Selector", "now": "A", "all": ["A"] },
            "Proxy": { "type": "Selector", "now": "B", "all": ["A", "B"] },
            "A": { "type": "Trojan" }, "B": { "type": "Trojan", "history": [] }
        }});
        let c = catalog_from(&v);
        let route = route_from(&v);
        assert_eq!((&route.leaf, &route.now, route.connected), (&c.leaf, &c.now, c.connected));
        assert_eq!((c.group.as_deref(), c.leaf.as_deref()), (Some("Proxy"), Some("B")));
        assert_eq!(c.groups[0].nodes[1].delay_ms, None);
        assert_eq!(c.groups.len(), 2);
        assert_eq!(catalog_from(&serde_json::json!({})).group, None);
    }

    #[test]
    fn retry_zero_targets_rechecks_isolated_burst_timeouts_and_active_leaf_only_on_bulk_outage() {
        let node = |name: &str, kind: &str, delay_ms: Option<u32>| ProxyNode {
            name: name.into(),
            kind: kind.into(),
            delay_ms,
            flag: "🇺🇸".into(),
            region: "美国".into(),
        };
        let cat = |leaf: &str, nodes: Vec<ProxyNode>| ProxyCatalog {
            connected: true,
            group: Some("PROXY".into()),
            now: Some("自动选路 (v6/v4)".into()),
            leaf: Some(leaf.into()),
            groups: vec![ProxyGroup {
                name: "PROXY".into(),
                kind: "Selector".into(),
                now: Some("自动选路 (v6/v4)".into()),
                leaf: Some(leaf.into()),
                selectable: true,
                nodes,
            }],
        };
        let isolated = cat(
            "LA · IPv6",
            vec![
                node("自动选路 (v6/v4)", "group", Some(170)),
                node("LA · IPv6", "Vless", Some(0)),
                node("LA · IPv4", "Vless", Some(185)),
            ],
        );
        assert_eq!(retry_zero_targets(&isolated, "PROXY"), vec!["LA · IPv6"]);

        let bulk = cat(
            "LA · IPv6",
            vec![
                node("LA · IPv6", "Vless", Some(0)),
                node("LA · IPv4", "Vless", Some(0)),
                node("SJ · IPv4", "Vless", Some(0)),
            ],
        );
        assert_eq!(retry_zero_targets(&bulk, "PROXY"), vec!["LA · IPv6"]);
    }
}
