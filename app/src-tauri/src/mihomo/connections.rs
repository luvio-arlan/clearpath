use super::ipc;
use serde::{Deserialize, Serialize};
use serde_json::Value;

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
    metadata: Value,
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

fn meta_str(m: &Value, key: &str) -> String {
    match m.get(key) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn is_probe(c: &RawConn) -> bool {
    c.chains.iter().any(|g| g == PROBE_GROUP) || meta_str(&c.metadata, "inboundName") == PROBE_LISTENER
}

fn to_live(c: RawConn) -> LiveConnection {
    let m = &c.metadata;
    let host = Some(meta_str(m, "host"))
        .filter(|h| !h.is_empty())
        .or_else(|| Some(meta_str(m, "sniffHost")).filter(|h| !h.is_empty()))
        .unwrap_or_else(|| meta_str(m, "destinationIP"));
    let process = meta_str(m, "process");
    let inbound = Some(meta_str(m, "inboundName")).filter(|s| !s.is_empty()).unwrap_or_else(|| meta_str(m, "type"));
    LiveConnection {
        host,
        port: meta_str(m, "destinationPort"),
        network: meta_str(m, "network").to_ascii_lowercase(),
        inbound,
        process,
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
    ConnectionsSnapshot {
        upload_total: raw.upload_total,
        download_total: raw.download_total,
        connections: raw.connections.unwrap_or_default().into_iter().filter(|c| !is_probe(c)).map(to_live).collect(),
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

pub async fn close_matching(pred: impl Fn(&LiveConnection) -> bool) -> Result<usize, String> {
    let snap = list().await?;
    let ids: Vec<String> = snap.connections.into_iter().filter(|c| pred(c)).map(|c| c.id).collect();
    let mut closed = 0usize;
    for id in &ids {
        if close(id).await.is_ok() {
            closed += 1;
        }
    }
    Ok(closed)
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
    fn close_rejects_path_injection() {
        assert!(valid_id("7c9e6679-7425-40de-944b-e07fc1f90ae7"));
        for bad in ["", "../configs", "a/b", "a?x=1", &"a".repeat(65)] {
            assert!(!valid_id(bad), "{bad}");
        }
    }
}
