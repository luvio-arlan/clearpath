mod ipc;
pub mod trace;
pub mod proxies;
mod traffic;
pub mod connections;
pub mod logs;

use crate::models::LocalShieldStatus;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use crate::subscription::compose::PROBE_GROUP;
pub use ipc::is_managed_active;
pub use traffic::{
    ensure_traffic_stream, latest_live_traffic, live_traffic_history, reconnect_traffic_stream,
    subscribe_live_traffic, LiveTrafficEvent,
};

pub fn set_managed_controller(controller: Option<(String, String)>, fake_ip: Option<bool>) {
    let previous = std::mem::replace(&mut *MANAGED_FAKE_IP.lock().unwrap_or_else(|e| e.into_inner()), fake_ip);
    if previous != fake_ip { invalidate_slow_shield(); }
    if ipc::set_managed_controller(controller) {
        invalidate_slow_shield();
        traffic::reconnect_traffic_stream();
        logs::reconnect();
    }
}

const SLOW_SHIELD_TTL: Duration = Duration::from_secs(30);

#[derive(Clone)]
struct CachedSlowShield {
    fetched_at: Instant,
    mihomo_source: String,
    mode: String,
    ipv6_disabled: Option<bool>,
    tcp_concurrent: Option<bool>,
    tun_enabled: Option<bool>,
    tun_stack: Option<String>,
    fake_ip_enabled: Option<bool>,
    quic_blocked: Option<bool>,
}

#[derive(Deserialize)]
struct MihomoTunCfg {
    enable: Option<bool>,
    stack: Option<String>,
}

#[derive(Deserialize)]
struct MihomoConfigsResp {
    mode: Option<String>,
    ipv6: Option<bool>,
    #[serde(rename = "tcp-concurrent")]
    tcp_concurrent: Option<bool>,
    tun: Option<MihomoTunCfg>,
}

#[derive(Deserialize)]
struct MihomoConnEntry {
    #[serde(default)]
    chains: Vec<String>,
}

#[derive(Deserialize)]
struct MihomoConnectionsResp<T = Vec<MihomoConnEntry>> {
    #[serde(default, rename = "uploadTotal")]
    upload_total: u64,
    #[serde(default, rename = "downloadTotal")]
    download_total: u64,
    #[serde(default)]
    connections: Option<T>,
}

#[derive(Deserialize)]
struct RuleExtra {
    #[serde(default)]
    disabled: bool,
}

#[derive(Deserialize)]
struct MihomoRuleEntry {
    extra: Option<RuleExtra>,
    #[serde(default, rename = "type")]
    rule_type: String,
    #[serde(default)]
    payload: String,
    #[serde(default)]
    proxy: String,
}

#[derive(Deserialize)]
struct MihomoRulesResp {
    rules: Vec<MihomoRuleEntry>,
}

static PREV_TRAFFIC: Mutex<Option<(Instant, u64, u64)>> = Mutex::new(None);
static SHIELD_GENERATION: AtomicU64 = AtomicU64::new(0);
static SLOW_SHIELD_CACHE: OnceLock<Mutex<Option<CachedSlowShield>>> = OnceLock::new();
static MANAGED_FAKE_IP: Mutex<Option<bool>> = Mutex::new(None);

fn quic_guard(rules: &[MihomoRuleEntry]) -> Option<bool> {
    let mut uncertain = false;
    for rule in rules {
        if rule.extra.as_ref().is_some_and(|e| e.disabled) { continue; }
        if rule.rule_type.eq_ignore_ascii_case("match") { break; }
        if !rule.proxy.eq_ignore_ascii_case("reject") || !rule.rule_type.eq_ignore_ascii_case("and") { continue; }
        let payload = rule.payload.to_ascii_lowercase().replace(' ', "");
        match payload.as_str() {
            "((network,udp)&&(dstport,443))" |
            "((network,udp)&&(dstport,443)&&(not,(!(or,((geosite,cn)||(geoip,cn))))))" => return Some(true),
            _ if payload.contains("(network,udp)") && payload.contains("(dstport,443)") => uncertain = true,
            _ => {}
        }
    }
    (!uncertain).then_some(false)
}

// 尚未发现内核时，先由 /configs 探明控制端。失败就不再为同一轮的每个端点
// 重复扫描套接字目录和连接默认端口。托管或已找到的控制端保持并发。
async fn with_config<C, E, T>(
    known: bool,
    config: impl std::future::Future<Output = Result<C, E>>,
    details: impl std::future::Future<Output = T>,
) -> Option<(C, T)> {
    if known {
        let (config, details) = tokio::join!(config, details);
        Some((config.ok()?, details))
    } else {
        Some((config.await.ok()?, details.await))
    }
}

fn cache_shield(
    generation: u64,
    (cfg, src): (MihomoConfigsResp, &'static str),
    rules_res: Result<(MihomoRulesResp, &'static str), String>,
) -> Option<CachedSlowShield> {
    let quic_blocked = rules_res.ok()
        .filter(|(_, source)| *source == src && cfg.mode.as_deref().is_some_and(|m| m.eq_ignore_ascii_case("rule")))
        .and_then(|(rules, _)| quic_guard(&rules.rules));
    let fake_ip_enabled = if src == "managed-core" {
        *MANAGED_FAKE_IP.lock().ok()?
    } else { None };

    let entry = CachedSlowShield {
        fetched_at: Instant::now(),
        mihomo_source: src.to_string(),
        mode: cfg.mode.unwrap_or_else(|| "rule".to_string()),
        ipv6_disabled: cfg.ipv6.map(|b| !b),
        tcp_concurrent: cfg.tcp_concurrent,
        tun_enabled: cfg.tun.as_ref().and_then(|t| t.enable),
        tun_stack: cfg.tun.and_then(|t| t.stack),
        fake_ip_enabled,
        quic_blocked,
    };

    if let Ok(mut guard) = SLOW_SHIELD_CACHE.get_or_init(|| Mutex::new(None)).lock() {
        // 重载前开始的请求不能把旧模式写回缓存。
        if generation == SHIELD_GENERATION.load(Ordering::Acquire) {
            *guard = Some(entry.clone());
        }
    }
    (generation == SHIELD_GENERATION.load(Ordering::Acquire)).then_some(entry)
}

pub async fn probe_local_shield(force_slow: bool, with_connections: bool) -> LocalShieldStatus {
    let mut shield = LocalShieldStatus {
        mihomo_source: "offline".to_string(),
        mode: "unknown".to_string(),
        ..Default::default()
    };

    let cached_slow = if !force_slow {
        SLOW_SHIELD_CACHE
            .get_or_init(|| Mutex::new(None))
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .filter(|c| c.fetched_at.elapsed() < SLOW_SHIELD_TTL)
    } else {
        None
    };

    let conns_fut = async {
        if with_connections {
            Some(ipc::get_typed::<MihomoConnectionsResp<ConnectionCounts>>("/connections").await)
        } else {
            None
        }
    };
    let (slow_opt, conns_res) = if let Some(cached) = cached_slow {
        match conns_fut.await {
            Some(Err(e)) => {
                if let Ok(mut g) = SLOW_SHIELD_CACHE.get_or_init(|| Mutex::new(None)).lock() {
                    *g = None;
                }
                (None, Some(Err(e)))
            }
            conns => (Some(cached), conns),
        }
    } else {
        let generation = SHIELD_GENERATION.load(Ordering::Acquire);
        let Some((config, (rules, conns))) = with_config(
            ipc::has_known_controller(),
            ipc::get_typed::<MihomoConfigsResp>("/configs"),
            async { tokio::join!(ipc::get_typed::<MihomoRulesResp>("/rules"), conns_fut) },
        ).await else {
            return shield;
        };
        (cache_shield(generation, config, rules), conns)
    };

    if let Some(slow) = slow_opt {
        shield.mihomo_connected = true;
        shield.mihomo_source = slow.mihomo_source;
        shield.mode = slow.mode;
        shield.ipv6_disabled = slow.ipv6_disabled;
        shield.tcp_concurrent = slow.tcp_concurrent;
        shield.tun_enabled = slow.tun_enabled;
        shield.tun_stack = slow.tun_stack;
        shield.fake_ip_enabled = slow.fake_ip_enabled;
        shield.quic_blocked = slow.quic_blocked;
    }

    if shield.mihomo_connected {
        ensure_traffic_stream();
        let live_sample = latest_live_traffic();

        if let Some(s) = live_sample {
            shield.local_up_bps = s.up_bps;
            shield.local_down_bps = s.down_bps;
            shield.local_up_total = s.up_total;
            shield.local_down_total = s.down_total;
        }

        if let Some(Ok((conns, _))) = conns_res {
            if shield.local_up_total == 0 {
                shield.local_up_total = conns.upload_total;
            }
            if shield.local_down_total == 0 {
                shield.local_down_total = conns.download_total;
            }

            if live_sample.is_none() {
                let now = Instant::now();
                if let Ok(mut guard) = PREV_TRAFFIC.lock() {
                    if let Some((prev_t, prev_up, prev_down)) = *guard {
                        let dt = now.duration_since(prev_t).as_secs_f64();
                        if dt >= 0.25 {
                            shield.local_up_bps =
                                (conns.upload_total.saturating_sub(prev_up) as f64 / dt) as u64;
                            shield.local_down_bps =
                                (conns.download_total.saturating_sub(prev_down) as f64 / dt) as u64;
                        }
                    }
                    *guard = Some((now, conns.upload_total, conns.download_total));
                }
            }

            let counts = conns.connections.unwrap_or_default();
            shield.active_connections = counts.active;
            shield.direct_connections = counts.direct;
            shield.proxy_connections = counts.proxy;
        }
    }

    shield
}

pub(crate) fn is_direct_outbound(name: &str) -> bool {
    let t = name.trim();
    t.eq_ignore_ascii_case("DIRECT") || t.eq_ignore_ascii_case("DIRECT-V4")
}

/// 轮询只需要三个计数。逐条读取，连接详情和出口识别仍使用完整链。
#[derive(Default)]
struct ConnectionCounts {
    active: usize,
    direct: usize,
    proxy: usize,
}

impl<'de> Deserialize<'de> for ConnectionCounts {
    fn deserialize<D: serde::Deserializer<'de>>(decoder: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        struct Entry {
            #[serde(default, deserialize_with = "first_outbound")]
            chains: Outbound,
        }
        struct Counts;
        impl<'de> serde::de::Visitor<'de> for Counts {
            type Value = ConnectionCounts;
            fn expecting(&self, fmt: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                fmt.write_str("连接列表")
            }
            fn visit_seq<S: serde::de::SeqAccess<'de>>(self, mut seq: S) -> Result<Self::Value, S::Error> {
                let mut counts = ConnectionCounts::default();
                while let Some(entry) = seq.next_element::<Entry>()? {
                    counts.active += 1;
                    match entry.chains {
                        Outbound::Direct => counts.direct += 1,
                        Outbound::Proxy => counts.proxy += 1,
                        Outbound::Other => (),
                    }
                }
                Ok(counts)
            }
        }
        decoder.deserialize_seq(Counts)
    }
}

#[derive(Default)]
enum Outbound {
    Direct,
    Proxy,
    #[default]
    Other,
}

fn first_outbound<'de, D: serde::Deserializer<'de>>(decoder: D) -> Result<Outbound, D::Error> {
    #[derive(Deserialize)]
    struct Name<'a>(#[serde(borrow)] std::borrow::Cow<'a, str>);
    struct Chain;
    impl<'de> serde::de::Visitor<'de> for Chain {
        type Value = Outbound;
        fn expecting(&self, fmt: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            fmt.write_str("出站链")
        }
        fn visit_seq<S: serde::de::SeqAccess<'de>>(self, mut seq: S) -> Result<Self::Value, S::Error> {
            let Some(Name(first)) = seq.next_element()? else { return Ok(Outbound::Other) };
            // 后续成员也必须是合法字符串，与读取 Vec<String> 时保持一致。
            while seq.next_element::<Name<'_>>()?.is_some() {}
            Ok(if is_direct_outbound(&first) {
                Outbound::Direct
            } else if is_non_proxy_outbound(&first) {
                Outbound::Other
            } else {
                Outbound::Proxy
            })
        }
    }
    decoder.deserialize_seq(Chain)
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ActiveProxyInfo {
    pub connected: bool,
    pub mode: Option<String>,
    pub proxy_name: Option<String>,
}

pub(crate) fn is_non_proxy_outbound(name: &str) -> bool {
    is_direct_outbound(name)
        || ["", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE"]
            .iter()
            .any(|s| name.trim().eq_ignore_ascii_case(s))
}

fn is_group_type(kind: &str) -> bool {
    ["selector", "urltest", "fallback", "loadbalance", "relay"]
        .iter()
        .any(|s| kind.trim().eq_ignore_ascii_case(s))
}

fn resolve_active_proxy_name(
    proxies_val: Option<&serde_json::Value>,
    conns: &[MihomoConnEntry],
) -> Option<String> {
    let mut counts: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
    for conn in conns.iter().filter(|c| c.chains.last().map(String::as_str) != Some(PROBE_GROUP)) {
        if let Some(first) = conn.chains.first().map(String::as_str) {
            if !is_non_proxy_outbound(first) {
                *counts.entry(first).or_insert(0) += 1;
            }
        }
    }
    if let Some((best, _)) = counts
        .into_iter()
        .max_by(|(name_a, count_a), (name_b, count_b)| {
            count_a.cmp(count_b).then_with(|| name_b.cmp(name_a))
        })
    {
        return Some(best.to_string());
    }

    let map = proxies_val?.get("proxies")?.as_object()?;
    let follow_chain = |start: &str| -> Option<String> {
        let mut curr = start;
        let mut seen = std::collections::HashSet::new();
        for _ in 0..8 {
            if !seen.insert(curr) || is_non_proxy_outbound(curr) {
                return None;
            }
            let Some(entry) = map.get(curr) else {
                return Some(curr.to_owned());
            };
            let kind = entry.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if is_non_proxy_outbound(kind) {
                return None;
            }
            if let Some(now) = entry
                .get("now")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
            {
                curr = now;
                continue;
            }
            if !is_group_type(kind) {
                return Some(curr.to_owned());
            }
            return None;
        }
        None
    };

    if let Some(leaf) = follow_chain("GLOBAL") {
        return Some(leaf);
    }

    let mut selectors: Vec<&str> = map
        .iter()
        .filter_map(|(name, entry)| {
            let kind = entry.get("type").and_then(|v| v.as_str())?;
            (name != "GLOBAL"
                && name != PROBE_GROUP
                && kind.eq_ignore_ascii_case("Selector")
                && entry.get("now").and_then(|v| v.as_str()).is_some())
            .then_some(name.as_str())
        })
        .collect();
    selectors.sort_by_key(|name| {
        let lower = name.to_ascii_lowercase();
        let preferred = lower.contains("proxy") || name.contains("节点") || name.contains("选择");
        (!preferred, *name)
    });
    for root in selectors {
        if let Some(leaf) = follow_chain(root) {
            return Some(leaf);
        }
    }
    None
}

pub async fn detect_active_proxy() -> ActiveProxyInfo {
    let Some(((cfg, _), (proxies_res, conns_res))) = with_config(
        ipc::has_known_controller(),
        ipc::get_typed::<MihomoConfigsResp>("/configs"),
        async {
            tokio::join!(
                ipc::get_typed::<serde_json::Value>("/proxies"),
                ipc::get_typed::<MihomoConnectionsResp>("/connections"),
            )
        },
    ).await else {
        return ActiveProxyInfo::default();
    };
    let proxies_val = proxies_res.ok().map(|(v, _)| v);
    let conns = conns_res
        .ok()
        .and_then(|(c, _)| c.connections)
        .unwrap_or_default();
    ActiveProxyInfo {
        connected: true,
        mode: cfg.mode,
        proxy_name: resolve_active_proxy_name(proxies_val.as_ref(), &conns),
    }
}

pub async fn reload_config_path(path: &std::path::Path) -> Result<&'static str, String> {
    let body = serde_json::json!({ "path": path.to_string_lossy() }).to_string();
    let source = ipc::send_json(hyper::Method::PUT, "/configs?force=true", bytes::Bytes::from(body)).await?;
    let _ = ipc::send_json(hyper::Method::POST, "/cache/dns/flush", bytes::Bytes::new()).await;
    invalidate_slow_shield();
    Ok(source)
}

/// 只断连接与 DNS 缓存，保留 Fake-IP 映射：App 手里缓存的假地址仍能被还原。
pub async fn reset_connections() {
    let _ = ipc::send_json(hyper::Method::DELETE, "/connections", bytes::Bytes::new()).await;
    let _ = ipc::send_json(hyper::Method::POST, "/cache/dns/flush", bytes::Bytes::new()).await;
}

pub async fn reset_before_sleep(sleep_start_ms: i64) {
    reset_snapshot(connections::snapshot_ids(connections::Cleanup::Before(sleep_start_ms)).await).await;
}

pub async fn reset_stalled_leaf(leaf: &str) {
    reset_snapshot(connections::snapshot_ids(connections::Cleanup::Leaf(leaf)).await).await;
}

pub(crate) async fn reset_snapshot(ids: Vec<String>) {
    let flush = ipc::send_json(hyper::Method::POST, "/cache/dns/flush", bytes::Bytes::new());
    let (_, result) = tokio::join!(connections::close_snapshot(ids), flush);
    if result.is_err() {
        crate::storage::log::record("warn", "刷新内核 DNS 缓存失败");
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LiveRule {
    pub rule_type: String,
    pub payload: String,
    pub proxy: String,
}

pub async fn live_rules() -> Option<Vec<LiveRule>> {
    let (resp, _) = ipc::get_typed::<MihomoRulesResp>("/rules").await.ok()?;
    Some(
        resp.rules
            .into_iter()
            .map(|r| LiveRule { rule_type: r.rule_type, payload: r.payload, proxy: r.proxy })
            .collect(),
    )
}

/// 让内核重新下载 GeoIP / GeoSite / MMDB；下载走内核自身分流，失败时内核返回 5xx。
pub async fn update_geo_data() -> Result<(), String> {
    ipc::send_json_with_timeout(hyper::Method::POST, "/configs/geo", bytes::Bytes::from_static(b"{}"), std::time::Duration::from_secs(120))
        .await
        .map(|_| ())
        .map_err(|e| format!("规则数据库更新失败：{e}"))
}

pub async fn live_mode() -> Option<String> {
    ipc::get_typed::<MihomoConfigsResp>("/configs")
        .await
        .ok()
        .and_then(|(cfg, _)| cfg.mode)
        .map(|m| m.to_ascii_lowercase())
}

pub async fn set_mode(mode: &str) -> Result<&'static str, String> {
    let body = serde_json::json!({ "mode": mode }).to_string();
    let source = ipc::send_json(hyper::Method::PATCH, "/configs", bytes::Bytes::from(body)).await?;
    if mode.eq_ignore_ascii_case("global") {
        proxies::sync_global_to_primary().await;
    }
    reset_connections().await;
    invalidate_slow_shield();
    Ok(source)
}

pub(crate) fn invalidate_slow_shield() {
    SHIELD_GENERATION.fetch_add(1, Ordering::AcqRel);
    if let Ok(mut guard) = SLOW_SHIELD_CACHE.get_or_init(|| Mutex::new(None)).lock() {
        *guard = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cold_probe_discovers_once_and_recovers_on_the_next_sample() {
        let requests = std::cell::Cell::new(0);
        let details = || async {
            requests.set(requests.get() + 1);
            42
        };
        assert_eq!(with_config(false, async { Err::<u8, _>(()) }, details()).await, None);
        assert_eq!(requests.get(), 0);
        assert_eq!(with_config(false, async { Ok::<_, ()>(1) }, details()).await, Some((1, 42)));
        assert_eq!(requests.get(), 1);
    }

    #[tokio::test]
    async fn known_controller_keeps_concurrent_config_and_detail_requests() {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let observed = tokio::time::timeout(Duration::from_secs(1),
            with_config(true, rx, async { tx.send(10).unwrap(); 20 }),
        ).await.unwrap();
        assert_eq!(observed, Some((10, 20)));
    }

    #[test]
    fn rule_probe_matches_core_payloads_and_ignores_disabled_or_unreachable_rules() {
        let rule = |payload: &str| MihomoRuleEntry { rule_type:"AND".into(), proxy:"REJECT".into(), payload:payload.into(), extra:None };
        let full = "((Network,udp) && (DstPort,443))";
        assert_eq!(quic_guard(&[rule(full)]), Some(true));
        assert_eq!(quic_guard(&[rule("((Network,udp) && (DstPort,443) && (NOT,(!(OR,((GeoSite,CN) || (GeoIP,cn))))))")]), Some(true));
        assert_eq!(quic_guard(&[rule("((Network,udp) && (DstPort,1443))")]), Some(false));
        assert_eq!(quic_guard(&[MihomoRuleEntry { extra:Some(RuleExtra{disabled:true}), ..rule(full) }]), Some(false));
        assert_eq!(quic_guard(&[MihomoRuleEntry { rule_type:"Match".into(), ..rule("") },rule(full)]), Some(false));
        assert_eq!(quic_guard(&[rule("((Network,udp) && (DstPort,443) && (Domain,example.org))")]), None);
    }

    #[test]
    fn network_change_discards_cached_direct_mode() {
        let engine = crate::engine::Engine::new(&Default::default(), None);
        let cache = SLOW_SHIELD_CACHE.get_or_init(|| Mutex::new(None));
        *cache.lock().unwrap() = Some(CachedSlowShield {
            fetched_at: Instant::now(),
            mode: "direct".into(),
            mihomo_source: String::new(),
            ipv6_disabled: None,
            tcp_concurrent: None,
            tun_enabled: None,
            tun_stack: None,
            fake_ip_enabled: None,
            quic_blocked: None,
        });
        engine.bump_net_epoch();
        assert!(cache.lock().unwrap().is_none());
    }

    #[test]
    fn custom_route_names_and_idle_connections_are_preserved() {
        let response = r#"{"connections":[
            {"chains":["REJECT-US","DIRECT"]},{"chains":[" Reject "]},{"chains":["reject-drop"]},
            {"chains":["DIRECT"]},{"chains":["Direct-V4"]},{"chains":["PASS"]},{"chains":["COMPATIBLE"]}
        ]}"#;
        assert_eq!(summary(response), (7, 2, 1));
        assert_eq!(summary(r#"{"connections":null}"#), (0, 0, 0));
        assert_eq!(summary("{}"), (0, 0, 0));
        let idle: MihomoConnectionsResp<ConnectionCounts> =
            serde_json::from_str(r#"{"uploadTotal":24,"downloadTotal":39,"connections":null}"#).unwrap();
        assert_eq!((idle.upload_total, idle.download_total), (24, 39));
    }

    fn summary(response: &str) -> (usize, usize, usize) {
        let stats: MihomoConnectionsResp<ConnectionCounts> = serde_json::from_str(response).unwrap();
        let counts = stats.connections.unwrap_or_default();
        (counts.active, counts.direct, counts.proxy)
    }

    #[test]
    fn summary_uses_first_hop_and_validates_entire_chain() {
        let response = r#"{"connections":[{},{"chains":[]},{"chains":["a\"b","DIRECT"]},{"chains":["DIRECT","a"]}]}"#;
        assert_eq!(summary(response), (4, 1, 1));
        for invalid in [
            r#"{"connections":[{"chains":["A",42]}]}"#,
            r#"{"connections":[{"chains":null}]}"#,
            r#"{"connections":[{"chains":"DIRECT"}]}"#,
        ] {
            assert!(serde_json::from_str::<MihomoConnectionsResp>(invalid).is_err());
            assert!(serde_json::from_str::<MihomoConnectionsResp<ConnectionCounts>>(invalid).is_err());
        }
    }

    #[test]
    fn reject_outbounds_are_neither_direct_nor_proxied_and_direct_v4_counts_as_direct() {
        let response = r#"{"connections":[
            {"chains":["DIRECT"]},{"chains":["DIRECT-V4"]},{"chains":["🇺🇸 US-1"]},
            {"chains":["REJECT"]},{"chains":["reject-drop"]},{"chains":["direct"]},{}
        ]}"#;
        assert_eq!(summary(response), (7, 3, 1));
        let conns = vec![
            MihomoConnEntry { chains: vec!["DIRECT-V4".into()] },
            MihomoConnEntry { chains: vec!["DIRECT-V4".into()] },
            MihomoConnEntry { chains: vec!["🇺🇸 US-v6".into(), "PROXY".into()] },
        ];
        assert_eq!(resolve_active_proxy_name(None, &conns).as_deref(), Some("🇺🇸 US-v6"));
    }

    #[test]
    fn resolve_active_proxy_prefers_live_connections_and_follows_selectors() {
        let conns = vec![
            MihomoConnEntry {
                chains: vec!["DIRECT".into()],
            },
            MihomoConnEntry {
                chains: vec!["REJECT-DROP".into()],
            },
            MihomoConnEntry {
                chains: vec!["🇺🇸 LA-01".into(), "PROXY".into()],
            },
            MihomoConnEntry {
                chains: vec!["🇺🇸 LA-01".into(), "PROXY".into()],
            },
            MihomoConnEntry {
                chains: vec!["🇯🇵 JP-02".into(), "PROXY".into()],
            },
        ];
        assert_eq!(
            resolve_active_proxy_name(None, &conns).as_deref(),
            Some("🇺🇸 LA-01")
        );

        let proxies = serde_json::json!({
            "proxies": {
                "GLOBAL": { "type": "Selector", "now": "DIRECT" },
                "节点选择": { "type": "Selector", "now": "美国自动" },
                "美国自动": { "type": "URLTest", "now": "🇺🇸 San Jose" },
                "🇺🇸 San Jose": { "type": "Vless" }
            }
        });
        assert_eq!(
            resolve_active_proxy_name(Some(&proxies), &[]).as_deref(),
            Some("🇺🇸 San Jose")
        );

        let cyclic = serde_json::json!({
            "proxies": {
                "GLOBAL": { "type": "Selector", "now": "A" },
                "A": { "type": "Selector", "now": "B" },
                "B": { "type": "Selector", "now": "A" }
            }
        });
        assert_eq!(resolve_active_proxy_name(Some(&cyclic), &[]), None);
    }
}
