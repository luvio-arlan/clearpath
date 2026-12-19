use super::{ipc, proxies::encode_segment};
use crate::exit_profile::{probe_exit_via, probe_host_exit_via, ExitIpDetail};
use crate::subscription::compose::{probe_candidates, probe_port, PROBE_GROUP};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU16, Ordering};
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
const VERIFY_BUDGET: Duration = Duration::from_millis(2500);
const EXIT_TTL: Duration = Duration::from_secs(10 * 60);
// 直连可达且无关隐私的握手目标，仅用于确认探针监听确属本内核。
const VERIFY_HOST: &str = "www.apple.com";

fn same_port(v: &Value, port: u16) -> bool {
    v.as_u64() == Some(u64::from(port)) || v.as_str().and_then(|s| s.parse::<u16>().ok()) == Some(port)
}

fn outcome_of(leaf: &str) -> &'static str {
    if super::is_direct_outbound(leaf) {
        return "direct";
    }
    match leaf.to_ascii_uppercase().as_str() {
        "REJECT" | "REJECT-DROP" => "reject",
        _ => "proxy",
    }
}

fn find_conn(conns: Conns, local_port: u16, host: &str) -> Option<RouteTrace> {
    conns.connections.into_iter().find_map(|c| {
        let m = &c.metadata;
        let host_match = m
            .get("host")
            .and_then(Value::as_str)
            .filter(|h| !h.is_empty())
            .or_else(|| m.get("destinationIP").and_then(Value::as_str))
            .is_some_and(|h| h.eq_ignore_ascii_case(host));
        let ours = m.get("sourcePort").is_some_and(|p| same_port(p, local_port)) && host_match;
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
    claim_via(local_mixed_port().await?, &host, TRACE_BUDGET).await
}

async fn claim_via(port: u16, host: &str, budget: Duration) -> Result<RouteTrace, String> {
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
    while started.elapsed() < budget {
        if let Ok((conns, _)) = ipc::get_typed::<Conns>("/connections").await {
            if let Some(found) = find_conn(conns, local_port, host) {
                return Ok(found);
            }
        }
        if closed {
            break;
        }
        // 读到 EOF 或连接复位说明内核已断开（拦截或出站失败）；再查一次连接表后收尾。
        match tokio::time::timeout(Duration::from_millis(150), stream.read(&mut buf)).await {
            Ok(Ok(0)) | Ok(Err(_)) => closed = true,
            _ => {}
        }
    }
    let outcome = if closed { "closed" } else { "timeout" };
    Ok(RouteTrace { host: host.to_string(), outcome: outcome.into(), rule: String::new(), rule_payload: String::new(), chains: Vec::new() })
}

static EXIT_CACHE: OnceLock<Mutex<HashMap<String, (Instant, ExitIpDetail)>>> = OnceLock::new();
static PROBE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static VERIFIED_PORT: AtomicU16 = AtomicU16::new(0);

fn via_probe_group(t: &RouteTrace) -> bool {
    t.chains.last().map(String::as_str) == Some(PROBE_GROUP)
}

async fn select_probe(endpoint: &str, name: &str) -> Result<(), String> {
    let body = serde_json::json!({ "name": name }).to_string();
    ipc::send_json(hyper::Method::PUT, endpoint, bytes::Bytes::from(body)).await?;
    let (group, _) = ipc::get_typed::<Value>(endpoint).await?;
    if group.get("now").and_then(Value::as_str) != Some(name) {
        return Err("出口探针未包含该节点，请重新开启代理后再试".into());
    }
    Ok(())
}

/// 候选端口可能被别的程序占用：先把探针组切到 DIRECT，经候选端口发起握手，
/// 只有内核连接表里出现经探针组的这条连接，才认定该端口是本内核的探针监听。
async fn locate_probe_port(endpoint: &str, mixed_port: u16) -> Result<u16, String> {
    select_probe(endpoint, "DIRECT").await?;
    let cached = VERIFIED_PORT.load(Ordering::Relaxed);
    let fixed = probe_port(mixed_port);
    let mut order = vec![cached];
    if fixed != cached {
        order.push(fixed);
    }
    for p in probe_candidates(mixed_port) {
        if !order.contains(&p) {
            order.push(p);
        }
    }
    for port in order.into_iter().filter(|p| *p > 0) {
        if claim_via(port, VERIFY_HOST, VERIFY_BUDGET).await.is_ok_and(|t| via_probe_group(&t)) {
            VERIFIED_PORT.store(port, Ordering::Relaxed);
            return Ok(port);
        }
    }
    VERIFIED_PORT.store(0, Ordering::Relaxed);
    Err("出口探针监听未就绪（端口可能被其他程序占用），请重新开启代理后再试".into())
}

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

/// 把出口探针组切到指定节点，经探针回环监听实测真实出口 IP；若传入 host，先探该域名自身出口以识别服务端按域名二次分流。
pub async fn probe_node_exit(node: &str, fresh: bool, host: Option<&str>) -> Result<ExitIpDetail, String> {
    if !ipc::is_managed_active() {
        return Err("仅澄径内核接管时可实测单个节点".into());
    }
    let clean_host = host
        .and_then(|h| crate::validate::host(h).ok())
        .map(|h| h.to_ascii_lowercase());
    let cache_key = match clean_host.as_deref() {
        Some(h) => format!("{node}::{h}"),
        None => node.to_string(),
    };
    if !fresh {
        if let Some(hit) = cached_exit(&cache_key) {
            return Ok(hit);
        }
    }
    let port = local_mixed_port().await?;
    let _guard = PROBE_LOCK.lock().await;
    let endpoint = format!("/proxies/{}", encode_segment(PROBE_GROUP));
    let probe = locate_probe_port(&endpoint, port).await?;
    select_probe(&endpoint, node).await?;
    let proxy = reqwest::Proxy::all(format!("http://127.0.0.1:{probe}")).map_err(|e| e.to_string())?;
    let client = crate::platform::http::client_builder()
        .proxy(proxy)
        .timeout(Duration::from_secs(10))
        .connect_timeout(Duration::from_secs(5))
        .user_agent(concat!("clearpath/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())?;
    let host_detail = match clean_host.as_deref() {
        Some(h) => probe_host_exit_via(&client, h).await,
        None => None,
    };
    let detail = match host_detail {
        Some(d) => d,
        None => probe_exit_via(&client)
            .await
            .ok_or("该节点当前无法连通，未取得出口 IP")?,
    };
    store_exit(&cache_key, &detail);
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
        assert_eq!(outcome_of("DIRECT-V4"), "direct");
        assert_eq!(outcome_of("⛓ HK → US"), "proxy");
        let probe = RouteTrace { host: VERIFY_HOST.into(), outcome: "direct".into(), rule: String::new(), rule_payload: String::new(), chains: vec!["DIRECT".into(), PROBE_GROUP.into()] };
        assert!(via_probe_group(&probe) && !via_probe_group(&t));

        let ip_conns: Conns = serde_json::from_value(serde_json::json!({
            "connections": [
                { "metadata": { "sourcePort": "50003", "host": "", "destinationIP": "1.1.1.1" }, "chains": ["HK", "Proxy"], "rule": "IP-CIDR", "rulePayload": "1.1.1.1/32" }
            ]
        }))
        .unwrap();
        let ip_trace = find_conn(ip_conns, 50003, "1.1.1.1").unwrap();
        assert_eq!((ip_trace.outcome.as_str(), ip_trace.rule.as_str()), ("proxy", "IP-CIDR"));
    }
}
