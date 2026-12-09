//! Live connection inspection and termination over the Mihomo controller (`/connections`).
use super::ipc;
use serde::{Deserialize, Serialize};

const MAX_ITEMS: usize = 300;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionItem {
    pub id: String,
    pub host: String,
    pub destination_ip: String,
    pub destination_port: String,
    pub network: String,
    pub conn_type: String,
    pub process: String,
    pub chains: Vec<String>,
    pub outbound: String,
    pub rule: String,
    pub rule_payload: String,
    pub upload: u64,
    pub download: u64,
    pub start: String,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionsSnapshot {
    pub connected: bool,
    pub upload_total: u64,
    pub download_total: u64,
    pub connections: Vec<ConnectionItem>,
}

#[derive(Deserialize)]
struct RawMeta {
    #[serde(default)]
    host: String,
    #[serde(default, rename = "destinationIP")]
    destination_ip: String,
    #[serde(default, rename = "destinationPort")]
    destination_port: String,
    #[serde(default)]
    network: String,
    #[serde(default, rename = "type")]
    conn_type: String,
    #[serde(default)]
    process: String,
    #[serde(default, rename = "processPath")]
    process_path: String,
}

#[derive(Deserialize)]
struct RawConn {
    #[serde(default)]
    id: String,
    metadata: RawMeta,
    #[serde(default)]
    upload: u64,
    #[serde(default)]
    download: u64,
    #[serde(default)]
    start: String,
    #[serde(default)]
    chains: Vec<String>,
    #[serde(default)]
    rule: String,
    #[serde(default, rename = "rulePayload")]
    rule_payload: String,
}

#[derive(Deserialize)]
struct RawResp {
    #[serde(default, rename = "uploadTotal")]
    upload_total: u64,
    #[serde(default, rename = "downloadTotal")]
    download_total: u64,
    #[serde(default)]
    connections: Option<Vec<RawConn>>,
}

fn process_label(process: &str, path: &str) -> String {
    let p = process.trim();
    if !p.is_empty() {
        return p.to_string();
    }
    path.trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .to_string()
}

fn map_response(raw: RawResp) -> ConnectionsSnapshot {
    let mut items: Vec<ConnectionItem> = raw
        .connections
        .unwrap_or_default()
        .into_iter()
        .map(|c| {
            let outbound = c.chains.first().cloned().unwrap_or_else(|| "DIRECT".into());
            let process = process_label(&c.metadata.process, &c.metadata.process_path);
            ConnectionItem {
                id: c.id,
                host: c.metadata.host,
                destination_ip: c.metadata.destination_ip,
                destination_port: c.metadata.destination_port,
                network: c.metadata.network,
                conn_type: c.metadata.conn_type,
                process,
                chains: c.chains,
                outbound,
                rule: c.rule,
                rule_payload: c.rule_payload,
                upload: c.upload,
                download: c.download,
                start: c.start,
            }
        })
        .collect();
    items.sort_by(|a, b| (b.download + b.upload).cmp(&(a.download + a.upload)).then_with(|| b.start.cmp(&a.start)));
    items.truncate(MAX_ITEMS);
    ConnectionsSnapshot {
        connected: true,
        upload_total: raw.upload_total,
        download_total: raw.download_total,
        connections: items,
    }
}

pub async fn list() -> ConnectionsSnapshot {
    match ipc::get_typed::<RawResp>("/connections").await {
        Ok((raw, _)) => map_response(raw),
        Err(_) => ConnectionsSnapshot::default(),
    }
}

pub async fn close(id: &str) -> Result<(), String> {
    let clean = id.trim();
    if clean.is_empty() || !clean.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return Err("连接 ID 格式无效".into());
    }
    ipc::send_json(hyper::Method::DELETE, &format!("/connections/{clean}"), bytes::Bytes::new())
        .await
        .map(|_| ())
}

pub async fn close_all() -> Result<(), String> {
    ipc::send_json(hyper::Method::DELETE, "/connections", bytes::Bytes::new())
        .await
        .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_and_sorts_connections_by_traffic() {
        let raw: RawResp = serde_json::from_value(serde_json::json!({
            "uploadTotal": 100,
            "downloadTotal": 500,
            "connections": [
                {
                    "id": "c1",
                    "metadata": { "host": "api.anthropic.com", "destinationIP": "1.2.3.4", "destinationPort": "443", "network": "tcp", "type": "TUN", "processPath": "/Applications/Claude.app/Contents/MacOS/Claude" },
                    "upload": 10, "download": 40, "start": "2026-12-09T10:00:00Z",
                    "chains": ["🇺🇸 LA-01", "🚀 节点选择"], "rule": "DOMAIN-SUFFIX", "rulePayload": "anthropic.com"
                },
                {
                    "id": "c2",
                    "metadata": { "host": "www.baidu.com", "destinationIP": "110.242.68.3", "destinationPort": "443", "network": "tcp", "type": "TUN", "process": "curl" },
                    "upload": 50, "download": 200, "start": "2026-12-09T10:00:01Z",
                    "chains": ["DIRECT"], "rule": "GEOSITE", "rulePayload": "cn"
                }
            ]
        }))
        .unwrap();
        let snap = map_response(raw);
        assert!(snap.connected);
        assert_eq!(snap.connections.len(), 2);
        assert_eq!(snap.connections[0].id, "c2");
        assert_eq!(snap.connections[0].process, "curl");
        assert_eq!(snap.connections[1].process, "Claude");
        assert_eq!(snap.connections[1].outbound, "🇺🇸 LA-01");
    }
}
