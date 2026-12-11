use super::{ipc, proxies::encode_segment};
use crate::exit_profile::{probe_exit_via, ExitIpDetail};
use crate::subscription::compose::{probe_port, PROBE_GROUP};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

/// 内核对一个域名的真实判定：命中哪条规则、经哪些策略组、最终由哪个节点出站。
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RouteTrace {
    pub host: String,
    /// proxy / direct / reject / closed（连接被断开：多为拦截或节点不可用）
    pub outcome: String,
    pub rule: String,
    pub rule_payload: String,
    /// Mihomo 原序：出站节点在前，命中的策略组在后。
    pub chains: Vec<String>,
}

#[derive(Deserialize)]
struct Configs {
    #[serde(default, rename = "mixed-port")]
    mixed_port: u16,
    #[serde(default)]
    port: u16,
}

#[derive(Deserialize)]
struct Conn {
    #[serde(default)]
    metadata: Value,
    #[serde(default)]
    chains: Vec<String>,
    #[serde(default)]
    rule: String,
    #[serde(default, rename = "rulePayload")]
    rule_payload: String,
}

#[derive(Deserialize)]
struct Conns {
    #[serde(default)]
    connections: Vec<Conn>,
}

const TRACE_BUDGET: Duration = Duration::from_secs(6);
const EXIT_TTL: Duration = Duration::from_secs(10 * 60);

fn same_port(v: &Value, port: u16) -> bool {
    v.as_u64() == Some(u64::from(port)) || v.as_str().and_then(|s| s.parse::<u16>().ok()) == Some(port)
}

fn outcome_of(leaf: &str) -> &'static str {
    match leaf.to_ascii_uppercase().as_str() {
        "DIRECT" => "direct",
        "REJECT" | "REJECT-DROP" => "reject",
        _ => "proxy",
    }
}

fn find_conn(conns: Conns, local_port: u16, host: &str) -> Option<RouteTrace> {
    conns.connections.into_iter().find_map(|c| {
        let m = &c.metadata;
        let ours = m.get("sourcePort").is_some_and(|p| same_port(p, local_port))
            && m.get("host").and_then(Value::as_str).is_some_and(|h| h.eq_ignore_ascii_case(host));
        ours.then(|| RouteTrace {
            host: host.to_string(),
            outcome: outcome_of(c.chains.first().map_or("", String::as_str)).into(),
            rule: c.rule,
            rule_payload: c.rule_payload,
            chains: c.chains,
        })
    })
}

async fn local_mixed_port() -> Result<u16, String> {
    let (cfg, _) = ipc::get_typed::<Configs>("/configs").await?;
    [cfg.mixed_port, cfg.port].into_iter().find(|p| *p > 0).ok_or_else(|| "内核未开放本地代理端口".to_string())
}

/// 经本机代理端口对 host:443 发起 CONNECT，再从 /connections 按本地源端口认领这条连接，读出内核的真实判定。
pub async fn trace_host(raw_host: &str) -> Result<RouteTrace, String> {
    let host = crate::validate::host(raw_host)?.to_ascii_lowercase();
    let port = local_mixed_port().await?;
    let mut stream = tokio::time::timeout(Duration::from_secs(2), TcpStream::connect(("127.0.0.1", port)))
        .await
        .map_err(|_| "连接本地代理端口超时".to_string())?
        .map_err(|e| format!("连接本地代理端口失败: {e}"))?;
    let local_port = stream.local_addr().map_err(|e| e.to_string())?.port();
    let target = if host.contains(':') { format!("[{host}]:443") } else { format!("{host}:443") };
    stream
        .write_all(format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n\r\n").as_bytes())
        .await
        .map_err(|e| format!("发送探测请求失败: {e}"))?;
    let started = Instant::now();
    let mut buf = [0u8; 512];
    let mut closed = false;
    while started.elapsed() < TRACE_BUDGET {
        if let Ok((conns, _)) = ipc::get_typed::<Conns>("/connections").await {
            if let Some(found) = find_conn(conns, local_port, &host) {
                return Ok(found);
            }
        }
        if closed {
            break;
        }
        // 读到 EOF 说明内核已断开（拦截或出站失败）；再查一次连接表后收尾。
        if let Ok(Ok(0)) = tokio::time::timeout(Duration::from_millis(150), stream.read(&mut buf)).await {
            closed = true;
        }
    }
    Ok(RouteTrace { host, outcome: if closed { "closed" } else { "timeout" }.into(), rule: String::new(), rule_payload: String::new(), chains: Vec::new() })
}

static EXIT_CACHE: OnceLock<Mutex<HashMap<String, (Instant, ExitIpDetail)>>> = OnceLock::new();
static PROBE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn cached_exit(node: &str) -> Option<ExitIpDetail> {
    let guard = EXIT_CACHE.get_or_init(Default::default).lock().ok()?;
    guard.get(node).filter(|(at, _)| at.elapsed() < EXIT_TTL).map(|(_, d)| d.clone())
}

fn store_exit(node: &str, detail: &ExitIpDetail) {
    if let Ok(mut guard) = EXIT_CACHE.get_or_init(Default::default).lock() {
        guard.retain(|_, (at, _)| at.elapsed() < EXIT_TTL);
        if guard.len() >= 64 {
            guard.clear();
        }
        guard.insert(node.to_string(), (Instant::now(), detail.clone()));
    }
}

pub fn invalidate_exit_cache() {
    if let Some(cache) = EXIT_CACHE.get() {
        if let Ok(mut guard) = cache.lock() {
            guard.clear();
        }
    }
}

/// 把出口探针组切到指定节点，经探针回环监听实测其真实出口 IP；只在澄径内核接管时可用。
pub async fn probe_node_exit(node: &str, fresh: bool) -> Result<ExitIpDetail, String> {
    if !ipc::is_managed_active() {
        return Err("仅澄径内核接管时可实测单个节点".into());
    }
    if !fresh {
        if let Some(hit) = cached_exit(node) {
            return Ok(hit);
        }
    }
    let port = local_mixed_port().await?;
    let _guard = PROBE_LOCK.lock().await;
    let endpoint = format!("/proxies/{}", encode_segment(PROBE_GROUP));
    let body = serde_json::json!({ "name": node }).to_string();
    ipc::send_json(hyper::Method::PUT, &endpoint, bytes::Bytes::from(body)).await?;
    let (group, _) = ipc::get_typed::<Value>(&endpoint).await?;
    if group.get("now").and_then(Value::as_str) != Some(node) {
        return Err("出口探针未包含该节点，请重新开启代理后再试".into());
    }
    let proxy = reqwest::Proxy::all(format!("http://127.0.0.1:{}", probe_port(port))).map_err(|e| e.to_string())?;
    let client = crate::platform::http::client_builder()
        .proxy(proxy)
        .timeout(Duration::from_secs(8))
        .connect_timeout(Duration::from_secs(3))
        .user_agent(concat!("clearpath/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())?;
    let detail = probe_exit_via(&client).await.ok_or("该节点当前无法连通，未取得出口 IP")?;
    store_exit(node, &detail);
    Ok(detail)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claims_only_our_connection_by_source_port_and_host() {
        let conns: Conns = serde_json::from_value(serde_json::json!({
            "connections": [
                { "metadata": { "sourcePort": "50001", "host": "a.com" }, "chains": ["HK", "Proxy"], "rule": "Match", "rulePayload": "" },
                { "metadata": { "sourcePort": "50002", "host": "a.com" }, "chains": ["DIRECT"], "rule": "GeoSite", "rulePayload": "cn" }
            ]
        }))
        .unwrap();
        let t = find_conn(conns, 50002, "a.com").unwrap();
        assert_eq!((t.outcome.as_str(), t.rule.as_str(), t.rule_payload.as_str()), ("direct", "GeoSite", "cn"));
        assert!(same_port(&serde_json::json!(443), 443) && !same_port(&serde_json::json!("x"), 443));
        assert_eq!(outcome_of("REJECT-DROP"), "reject");
        assert_eq!(outcome_of("⛓ HK → US"), "proxy");
    }
}
