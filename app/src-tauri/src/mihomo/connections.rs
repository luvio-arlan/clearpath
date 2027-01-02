use super::ipc;
use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

// 出口探针流量是澄径自身的测量，不展示给用户。
use crate::subscription::compose::{PROBE_GROUP, PROBE_LISTENER};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LiveConnection {
    pub id: String,
    pub host: String,
    pub port: String,
    pub network: String,
    pub inbound: String,
    pub process: String,
    pub rule: String,
    pub rule_payload: String,
    /// Mihomo 原序：出站节点在前，命中的策略组在后。
    pub chains: Vec<String>,
    pub upload: u64,
    pub download: u64,
    pub start_ms: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionsSnapshot {
    pub upload_total: u64,
    pub download_total: u64,
    pub connections: Vec<LiveConnection>,
}

#[derive(Deserialize)]
struct RawConn {
    #[serde(default)]
    id: String,
    #[serde(default)]
    metadata: Metadata,
    #[serde(default)]
    chains: Vec<String>,
    #[serde(default)]
    rule: String,
    #[serde(default, rename = "rulePayload")]
    rule_payload: String,
    #[serde(default)]
    upload: u64,
    #[serde(default)]
    download: u64,
    #[serde(default)]
    start: String,
}

#[derive(Deserialize)]
struct RawConns {
    #[serde(default, rename = "uploadTotal")]
    upload_total: u64,
    #[serde(default, rename = "downloadTotal")]
    download_total: u64,
    #[serde(default)]
    connections: Option<Vec<RawConn>>,
}

#[derive(Default)]
struct Metadata {
    host: String,
    port: String,
    network: String,
    inbound: String,
    process: String,
    probe: bool,
}

// 只保留界面字段。未知字段（包括路径和地理信息）直接跳过，兼容旧控制器的非对象 metadata。
impl<'de> Deserialize<'de> for Metadata {
    fn deserialize<D: serde::Deserializer<'de>>(decoder: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        struct Key<'a>(#[serde(borrow)] std::borrow::Cow<'a, str>);
        struct Fields;
        impl<'de> serde::de::Visitor<'de> for Fields {
            type Value = Metadata;
            fn expecting(&self, fmt: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                fmt.write_str("连接元数据")
            }
            fn visit_unit<E>(self) -> Result<Metadata, E> { Ok(Metadata::default()) }
            fn visit_bool<E>(self, _: bool) -> Result<Metadata, E> { Ok(Metadata::default()) }
            fn visit_str<E>(self, _: &str) -> Result<Metadata, E> { Ok(Metadata::default()) }
            fn visit_i64<E>(self, _: i64) -> Result<Metadata, E> { Ok(Metadata::default()) }
            fn visit_u64<E>(self, _: u64) -> Result<Metadata, E> { Ok(Metadata::default()) }
            fn visit_f64<E>(self, _: f64) -> Result<Metadata, E> { Ok(Metadata::default()) }
            fn visit_seq<S: serde::de::SeqAccess<'de>>(self, mut seq: S) -> Result<Metadata, S::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(Metadata::default())
            }
            fn visit_map<M: serde::de::MapAccess<'de>>(self, mut fields: M) -> Result<Metadata, M::Error> {
                let mut meta = Metadata::default();
                let mut sniff = String::new();
                let mut destination = String::new();
                let mut kind = String::new();
                while let Some(Key(key)) = fields.next_key()? {
                    let slot = match key.as_ref() {
                        "host" => &mut meta.host,
                        "sniffHost" => &mut sniff,
                        "destinationIP" => &mut destination,
                        "destinationPort" => &mut meta.port,
                        "network" => &mut meta.network,
                        "inboundName" => &mut meta.inbound,
                        "type" => &mut kind,
                        "process" => &mut meta.process,
                        _ => { fields.next_value::<IgnoredAny>()?; continue; }
                    };
                    // 字符串直接接管，端口等数字沿用 JSON 的显示格式，同名字段最后一项生效。
                    *slot = match fields.next_value()? {
                        serde_json::Value::String(s) => s,
                        serde_json::Value::Number(n) => n.to_string(),
                        _ => String::new(),
                    };
                }
                if meta.host.is_empty() {
                    meta.host = if sniff.is_empty() { destination } else { sniff };
                }
                meta.probe = meta.inbound == PROBE_LISTENER;
                if meta.inbound.is_empty() {
                    meta.inbound = kind;
                }
                meta.network.make_ascii_lowercase();
                Ok(meta)
            }
        }
        decoder.deserialize_any(Fields)
    }
}

fn is_probe(c: &RawConn) -> bool {
    c.metadata.probe || c.chains.iter().any(|g| g == PROBE_GROUP)
}

fn to_live(c: RawConn) -> LiveConnection {
    let m = c.metadata;
    LiveConnection {
        host: m.host,
        port: m.port,
        network: m.network,
        inbound: m.inbound,
        process: m.process,
        start_ms: crate::clock::parse(&c.start).map_or(0, crate::clock::millis),
        id: c.id,
        rule: c.rule,
        rule_payload: c.rule_payload,
        chains: c.chains,
        upload: c.upload,
        download: c.download,
    }
}

fn build_snapshot(raw: RawConns) -> ConnectionsSnapshot {
    let mut connections: Vec<_> = raw.connections.unwrap_or_default().into_iter()
        .filter(|c| !is_probe(c)).map(to_live).collect();
    // 就地转换后 Vec 可能保留比展示行更大的原始记录容量，序列化前释放多余空间。
    connections.shrink_to_fit();
    ConnectionsSnapshot {
        upload_total: raw.upload_total,
        download_total: raw.download_total,
        connections,
    }
}

pub async fn list() -> Result<ConnectionsSnapshot, String> {
    let (raw, _) = ipc::get_typed::<RawConns>("/connections").await?;
    Ok(build_snapshot(raw))
}

fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

pub async fn close(id: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err("连接标识无效".into());
    }
    ipc::send_json(hyper::Method::DELETE, &format!("/connections/{id}"), bytes::Bytes::new()).await.map(|_| ())
}

pub async fn close_all() -> Result<(), String> {
    ipc::send_json(hyper::Method::DELETE, "/connections", bytes::Bytes::new()).await.map(|_| ())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseTarget {
    id: String,
    start_ms: i64,
}

#[derive(Debug, Serialize)]
pub struct CloseReport {
    confirmed: usize,
    skipped: usize,
    failed: usize,
}

fn requested_ids(targets: &[CloseTarget]) -> Result<HashMap<&str, i64>, String> {
    let mut ids = HashMap::with_capacity(targets.len());
    if targets.is_empty() || targets.iter().any(|t| !valid_id(&t.id) || ids.insert(t.id.as_str(), t.start_ms).is_some()) {
        return Err("连接列表无效，请刷新后重试".into());
    }
    Ok(ids)
}

fn matching_ids(mut requested: HashMap<&str, i64>, current: Vec<LiveConnection>) -> Vec<String> {
    current.into_iter()
        .filter(|row| row.start_ms > 0 && requested.remove(row.id.as_str()) == Some(row.start_ms))
        .map(|row| row.id)
        .collect()
}

/// 确认对话框打开时固定目标。只按仍存在且开始时间一致的 ID 逐条请求，不回退到全量断开。
pub async fn close_matching(targets: Vec<CloseTarget>) -> Result<CloseReport, String> {
    let requested = requested_ids(&targets)?;
    let ids = matching_ids(requested, list().await?.connections);
    let count = ids.len();
    let confirmed = tokio::time::timeout(std::time::Duration::from_secs(8), close_batch(ids, close)).await
        .map_err(|_| "断开超时，部分连接可能已断开，请查看最新列表")?;
    Ok(CloseReport { confirmed, skipped: targets.len().saturating_sub(count), failed: count - confirmed })
}

pub(super) enum Cleanup<'a> {
    Group(&'a str),
    Leaf(&'a str),
    Before(i64),
}

fn proxy_ids(raw: RawConns, scope: Cleanup<'_>) -> Vec<String> {
    raw.connections.unwrap_or_default().into_iter()
        .filter(|c| c.chains.first().is_some_and(|leaf| !super::is_non_proxy_outbound(leaf)))
        .filter(|c| match scope {
            Cleanup::Group(name) => c.chains.iter().skip(1).any(|g| g == name),
            Cleanup::Leaf(name) => c.chains.first().is_some_and(|leaf| leaf == name),
            Cleanup::Before(ms) => crate::clock::parse(&c.start).is_some_and(|at| crate::clock::millis(at) < ms),
        })
        .filter(|c| !is_probe(c) && valid_id(&c.id))
        .map(|c| c.id).collect()
}

pub(super) async fn snapshot_ids(scope: Cleanup<'_>) -> Vec<String> {
    let read = ipc::get_typed::<RawConns>("/connections");
    match tokio::time::timeout(std::time::Duration::from_secs(1), read).await {
        Ok(Ok((raw, _))) => proxy_ids(raw, scope),
        _ => {
            crate::storage::log::record("warn", "无法读取连接列表，跳过旧连接清理");
            Vec::new()
        }
    }
}

async fn close_batch(ids: Vec<String>, delete: impl AsyncFn(&str) -> Result<(), String> + Sync) -> usize {
    let mut closed = 0;
    for chunk in ids.chunks(4) {
        let delete = &delete;
        let one = |i: usize| async move {
            match chunk.get(i) {
                Some(id) => usize::from(delete(id).await.is_ok()),
                None => 0,
            }
        };
        let (a, b, c, d) = tokio::join!(one(0), one(1), one(2), one(3));
        closed += a + b + c + d;
    }
    closed
}

pub(super) async fn close_snapshot(ids: Vec<String>) {
    let total = ids.len();
    let result = tokio::time::timeout(std::time::Duration::from_secs(2), close_batch(ids, close)).await;
    if result.ok() != Some(total) {
        crate::storage::log::record("warn", "部分旧连接未确认关闭，请检查连接列表");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_connections_and_hides_exit_probe_traffic() {
        let raw: RawConns = serde_json::from_value(serde_json::json!({
            "uploadTotal": 10, "downloadTotal": 20,
            "connections": [
                {
                    "id": "5d1c-aa", "upload": 3, "download": 4, "start": "2026-12-10T10:00:00.5+08:00",
                    "metadata": { "network": "TCP", "type": "Tun", "host": "", "sniffHost": "api.example.com", "destinationIP": "203.0.113.9", "destinationPort": "443", "process": "curl" },
                    "chains": ["HK 01", "Proxy"], "rule": "DomainSuffix", "rulePayload": "example.com"
                },
                { "id": "b", "metadata": { "host": "", "destinationIP": "198.51.100.1", "destinationPort": 53, "inboundName": "DEFAULT-MIXED" }, "chains": ["DIRECT"], "rule": "Match" },
                { "id": "c", "metadata": { "host": "ip.sb" }, "chains": ["US 01", "🔍 出口探针"] },
                { "id": "d", "metadata": { "host": "ip.sb", "inboundName": "clearpath-exit-probe" }, "chains": ["US 01"] }
            ]
        }))
        .unwrap();
        let snap = build_snapshot(raw);
        assert_eq!((snap.upload_total, snap.download_total, snap.connections.len()), (10, 20, 2));
        let a = &snap.connections[0];
        assert_eq!((a.host.as_str(), a.port.as_str(), a.network.as_str(), a.inbound.as_str()), ("api.example.com", "443", "tcp", "Tun"));
        assert_eq!((a.rule_payload.as_str(), a.process.as_str(), a.start_ms), ("example.com", "curl", 1_796_868_000_500));
        let b = &snap.connections[1];
        assert_eq!((b.host.as_str(), b.port.as_str(), b.inbound.as_str(), b.start_ms), ("198.51.100.1", "53", "DEFAULT-MIXED", 0));
        let empty: RawConns = serde_json::from_value(serde_json::json!({ "connections": null })).unwrap();
        assert!(build_snapshot(empty).connections.is_empty());
    }

    #[test]
    fn metadata_preserves_number_formats_duplicates_and_fallbacks() {
        let raw = serde_json::from_str(r#"{"connections":[
            {"id":"first","metadata":{
                "host":"old","host":null,"sniffHost":"sniff.example","destinationIP":"ignored",
                "destinationPort":123.0,"process":42,"network":"TcP","inboundName":false,"type":"Mixed",
                "extra":{"nested":[false,2,{"host":"hidden"}]}
            }},
            {"id":"second","metadata":{
                "destinationIP":"fallback","sniffHost":[],"host":{},"type":"Tun","inboundName":17,
                "destinationPort":{"port":99},"process":false,"network":null
            }},
            {"id":"third","metadata":{"host":"main","sniffHost":"shadow","destinationPort":"0080"}}
        ]}"#).unwrap();
        let rows = build_snapshot(raw).connections;
        assert_eq!(rows.len(), 3);
        let a = &rows[0];
        assert_eq!((a.host.as_str(), a.port.as_str(), a.process.as_str(), a.network.as_str(), a.inbound.as_str()),
                   ("sniff.example", "123.0", "42", "tcp", "Mixed"));
        let b = &rows[1];
        assert_eq!((b.host.as_str(), b.port.as_str(), b.process.as_str(), b.network.as_str(), b.inbound.as_str()),
                   ("fallback", "", "", "", "17"));
        assert_eq!((rows[2].host.as_str(), rows[2].port.as_str()), ("main", "0080"));
    }

    #[test]
    fn non_object_metadata_keeps_rows_and_only_named_listener_is_a_probe() {
        let raw = || serde_json::from_value(serde_json::json!({"connections":[
            {"metadata":null},{"metadata":false},{"metadata":-1},{"metadata":2},{"metadata":1.2},
            {"metadata":"text"},{"metadata":[{},["ignored"]]},
            {"id":"type","chains":["leaf"],"metadata":{"type":PROBE_LISTENER}},
            {"id":"probe","chains":["leaf"],"metadata":{"inboundName":PROBE_LISTENER}}
        ]})).unwrap();
        let rows = build_snapshot(raw()).connections;
        assert_eq!(rows.len(), 8);
        assert!(rows[..7].iter().all(|row| row.host.is_empty() && row.inbound.is_empty()));
        assert_eq!((rows[7].id.as_str(), rows[7].inbound.as_str()), ("type", PROBE_LISTENER));
        assert_eq!(proxy_ids(raw(), Cleanup::Leaf("leaf")), ["type"]);
    }

    #[test]
    fn automatic_cleanup_only_targets_known_old_proxy_sessions() {
        let raw = || serde_json::from_value(serde_json::json!({"connections": [
            {"id":"old","chains":["leaf","main"],"start":"2025-01-01T00:00:00Z"},
            {"id":"other","chains":["independent","ai"],"start":"2026-01-01T00:00:00Z"},
            {"id":"unknown-time","chains":["another"]},
            {"id":"local","chains":["DIRECT-V4","main"]}, {"id":"unknown"},
            {"id":"pass","chains":["PASS"]}, {"id":"probe","chains":["leaf",PROBE_GROUP]},
            {"id":"direct","chains":["DIRECT"]}, {"id":"bad/id","chains":["leaf"]}
        ]})).unwrap();
        assert_eq!(proxy_ids(raw(), Cleanup::Group("main")), ["old"]);
        assert_eq!(proxy_ids(raw(), Cleanup::Leaf("leaf")), ["old"]);
        assert_eq!(proxy_ids(raw(), Cleanup::Before(1_767_225_600_000)), ["old"]);
    }

    #[tokio::test]
    async fn cleanup_limits_parallelism_and_counts_only_confirmed_closes() {
        use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
        let active = AtomicUsize::new(0);
        let peak = AtomicUsize::new(0);
        let count = close_batch((0..11).map(|n| n.to_string()).collect(), async |id: &str| {
            peak.fetch_max(active.fetch_add(1, Relaxed) + 1, Relaxed);
            tokio::task::yield_now().await;
            active.fetch_sub(1, Relaxed);
            if id == "3" { Err("closed".into()) } else { Ok(()) }
        }).await;
        assert_eq!((count, peak.load(Relaxed)), (10, 4));
    }

    #[test]
    fn matched_disconnect_never_expands_to_new_or_reused_ids() {
        let raw: RawConns = serde_json::from_value(serde_json::json!({"connections": [
            {"id":"kept","start":"2026-01-01T00:00:00Z"},
            {"id":"new","start":"2026-01-01T00:00:00Z"},
            {"id":"reused","start":"2026-01-01T00:00:01Z"},
            {"id":"unknown"},
            {"id":"probe","start":"2026-01-01T00:00:00Z","chains":["node",PROBE_GROUP]}
        ]})).unwrap();
        let targets = ["kept","reused","gone","unknown","probe"].map(|id| CloseTarget {
            id: id.into(), start_ms: if id == "unknown" {0} else {1_767_225_600_000},
        });
        assert_eq!(matching_ids(requested_ids(&targets).unwrap(), build_snapshot(raw).connections), ["kept"]);
    }

    #[tokio::test]
    async fn invalid_batches_are_rejected_before_reading_the_controller() {
        for ids in [vec![], vec!["good","bad/id"], vec!["one","one"]] {
            let targets = ids.into_iter().map(|id| CloseTarget { id: id.into(), start_ms: 12 }).collect();
            assert_eq!(close_matching(targets).await.unwrap_err(), "连接列表无效，请刷新后重试");
        }
    }

    #[test]
    fn close_rejects_path_injection() {
        assert!(valid_id("7c9e6679-7425-40de-944b-e07fc1f90ae7"));
        for bad in ["", "../configs", "a/b", "a?x=1", &"a".repeat(65)] {
            assert!(!valid_id(bad), "{bad}");
        }
    }
}
