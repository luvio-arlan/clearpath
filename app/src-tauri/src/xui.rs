use crate::models::{ClientQuota, NodeConfig, NodeSecrets, XuiStatus};
use crate::panel_tunnel::{self, PanelTransport};
use crate::vnstat;
use reqwest::Client;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const CLIENTS_CACHE_TTL: Duration = Duration::from_secs(15);

type ClientsCacheMap = HashMap<String, (Instant, Vec<ClientQuota>)>;

static XUI_CLIENTS: OnceLock<Mutex<HashMap<String, Client>>> = OnceLock::new();
static WARM_SESSIONS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static COOKIE_ONLY_SESSIONS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static CLIENTS_CACHE: OnceLock<Mutex<ClientsCacheMap>> = OnceLock::new();

pub fn panel_is_monitored(status: &XuiStatus) -> bool {
    !status.panel_transport.is_empty() && status.panel_transport != "none"
}

fn build_client() -> Result<Client, String> {
    crate::platform::http::client_builder()
        .cookie_store(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(6))
        .connect_timeout(Duration::from_secs(4))
        .pool_idle_timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| "初始化面板 HTTP 客户端失败".to_string())
}

pub fn evict_client(node_id: &str) {
    let prefix = format!("{}::", node_id);
    if let Some(map) = XUI_CLIENTS.get() {
        let mut guard = map.lock().unwrap_or_else(|p| p.into_inner());
        guard.retain(|k, _| !k.starts_with(&prefix));
    }
    if let Some(set) = WARM_SESSIONS.get() {
        let mut guard = set.lock().unwrap_or_else(|p| p.into_inner());
        guard.retain(|k| !k.starts_with(&prefix));
    }
    if let Some(set) = COOKIE_ONLY_SESSIONS.get() {
        let mut guard = set.lock().unwrap_or_else(|p| p.into_inner());
        guard.retain(|k| !k.starts_with(&prefix));
    }
    if let Some(cache) = CLIENTS_CACHE.get() {
        let mut guard = cache.lock().unwrap_or_else(|p| p.into_inner());
        guard.remove(node_id);
    }
    vnstat::forget(node_id);
}

fn get_or_create_client(node_id: &str, cache_key: &str) -> Result<Client, String> {
    let map = XUI_CLIENTS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(c) = guard.get(cache_key) {
        return Ok(c.clone());
    }
    let prefix = format!("{node_id}::");
    let is_stale = |k: &String| k.starts_with(&prefix) && k != cache_key;
    guard.retain(|k, _| !is_stale(k));
    for sessions in [&WARM_SESSIONS, &COOKIE_ONLY_SESSIONS] {
        if let Some(set) = sessions.get() {
            set.lock()
                .unwrap_or_else(|p| p.into_inner())
                .retain(|k| !is_stale(k));
        }
    }
    let client = build_client()?;
    guard.insert(cache_key.to_string(), client.clone());
    Ok(client)
}

fn last_known_clients(node_id: &str) -> Vec<ClientQuota> {
    // 失效状态写回缓存，防止下一次快速轮询重新分发旧链接。
    let Some(mut cache) = CLIENTS_CACHE.get().and_then(|m| m.lock().ok()) else {
        return Vec::new();
    };
    let Some((_, clients)) = cache.get_mut(node_id) else {
        return Vec::new();
    };
    for client in clients.iter_mut() {
        client.link_checks.stale = true;
        client.sub_url = None;
        client.sub_id = None;
    }
    clients.clone()
}

fn is_session_warm(cache_key: &str) -> bool {
    WARM_SESSIONS
        .get_or_init(|| Mutex::new(HashSet::new()))
        .lock()
        .ok()
        .is_some_and(|s| s.contains(cache_key))
}

fn mark_session_warm(cache_key: &str, warm: bool) {
    if let Ok(mut s) = WARM_SESSIONS
        .get_or_init(|| Mutex::new(HashSet::new()))
        .lock()
    {
        if warm {
            s.insert(cache_key.to_string());
        } else {
            s.remove(cache_key);
        }
    }
}

enum FetchErr {
    Transport(&'static str),
    Api(String),
}

impl FetchErr {
    fn into_message(self, tunnel: bool) -> String {
        match self {
            Self::Transport(_) if tunnel => "SSH 面板隧道连接中断，正在自动重连".into(),
            Self::Transport(reason) => format!("面板连接失败（{reason}）"),
            Self::Api(msg) => msg,
        }
    }
}

async fn login_with_cookie(
    client: &Client,
    panel_url: &str,
    username: &str,
    password: &str,
) -> Result<(), FetchErr> {
    let login_url = format!("{}/login", panel_url.trim_end_matches('/'));
    let resp = client
        .post(&login_url)
        .form(&[("username", username), ("password", password)])
        .send()
        .await
        .map_err(|e| FetchErr::Transport(crate::local_probe::describe_http_error(&e)))?;

    if !resp.status().is_success() {
        return Err(FetchErr::Api(format!("面板登录失败（HTTP {}）", resp.status().as_u16())));
    }
    let bytes = crate::local_probe::bounded_body(resp, 2 * 1024 * 1024)
        .await
        .map_err(FetchErr::Api)?;
    let body: Value = serde_json::from_slice(&bytes)
        .map_err(|_| FetchErr::Api("面板登录响应异常，请检查面板路径是否正确".into()))?;
    if body.get("success").and_then(|v| v.as_bool()) == Some(true) {
        Ok(())
    } else {
        Err(FetchErr::Api("面板账号或密码校验失败，请在「接入节点」检查凭据".into()))
    }
}

async fn fetch_authed_json(
    client: &Client,
    url: &str,
    method_post: bool,
    token: Option<&str>,
) -> Result<Value, FetchErr> {
    let mut req = if method_post { client.post(url) } else { client.get(url) };
    if let Some(t) = token.filter(|t| !t.is_empty()) {
        req = req.header("Authorization", format!("Bearer {t}"));
    }
    let resp = req
        .send()
        .await
        .map_err(|e| FetchErr::Transport(crate::local_probe::describe_http_error(&e)))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(FetchErr::Api(format!("面板接口返回 HTTP {}", status.as_u16())));
    }
    let bytes = crate::local_probe::bounded_body(resp, 2 * 1024 * 1024)
        .await
        .map_err(FetchErr::Api)?;
    let body: Value = serde_json::from_slice(&bytes)
        .map_err(|_| FetchErr::Api("面板返回非 JSON 内容，请检查面板路径或登录态".into()))?;
    validate_envelope(&body, url.ends_with("/status")).map_err(FetchErr::Api)?;
    Ok(body)
}

fn validate_envelope(body: &Value, status: bool) -> Result<(), String> {
    let valid_obj = if status {
        body["obj"].is_object()
    } else {
        body["obj"].is_array()
    };
    if body["success"].as_bool() == Some(true) && valid_obj {
        Ok(())
    } else {
        Err("面板接口响应异常，等待重试".into())
    }
}

fn u64_at(v: &Value, k: &str) -> u64 {
    v.get(k).and_then(Value::as_u64).unwrap_or(0)
}

fn parse_status_obj(status: &mut XuiStatus, val: &Value) {
    let Some(obj) = val.get("obj") else { return };
    status.connected = true;
    status.cpu_percent = obj.get("cpu").and_then(Value::as_f64).unwrap_or(0.0);
    if let Some(m) = obj.get("mem") {
        (status.mem_used, status.mem_total) = (u64_at(m, "current"), u64_at(m, "total"));
    }
    if let Some(s) = obj.get("swap") {
        (status.swap_used, status.swap_total) = (u64_at(s, "current"), u64_at(s, "total"));
    }
    if let Some(d) = obj.get("disk") {
        (status.disk_used, status.disk_total) = (u64_at(d, "current"), u64_at(d, "total"));
    }
    status.uptime_secs = u64_at(obj, "uptime");
    if let Some(loads) = obj.get("loads").and_then(Value::as_array) {
        for (idx, item) in loads.iter().take(3).enumerate() {
            status.loads[idx] = item.as_f64().unwrap_or(0.0);
        }
    }
    if let Some(x) = obj.get("xray") {
        status.xray_state = x.get("state").and_then(Value::as_str).unwrap_or("unknown").to_string();
        status.xray_version = x.get("version").and_then(Value::as_str).unwrap_or("").to_string();
    }
    if let Some(io) = obj.get("netIO") {
        (status.net_up_bps, status.net_down_bps) = (u64_at(io, "up"), u64_at(io, "down"));
    }
    if let Some(tr) = obj.get("netTraffic") {
        (status.net_sent_total, status.net_recv_total) = (u64_at(tr, "sent"), u64_at(tr, "recv"));
    }
    (status.tcp_count, status.udp_count) = (u64_at(obj, "tcpCount"), u64_at(obj, "udpCount"));
}

mod clients;
use clients::parse_clients;

pub async fn fetch_xui_telemetry(
    node: &NodeConfig,
    secrets: &NodeSecrets,
    force_slow: bool,
) -> (XuiStatus, Vec<ClientQuota>, bool) {
    let mut status = XuiStatus {
        xray_state: "unknown".to_string(),
        ..Default::default()
    };

    if node.panel_url.trim().is_empty() {
        status.panel_transport = "none".to_string();
        return (status, Vec::new(), false);
    }

    let has_token = secrets
        .api_token
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());
    let has_creds = node
        .panel_username
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
        && secrets
            .panel_password
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());

    if !has_token && !has_creds {
        status.error = Some("缺少 3x-ui 面板密码/Token，请在「接入节点」重新填入密码".to_string());
        return (status, Vec::new(), false);
    }

    let cached_clients = if !force_slow {
        CLIENTS_CACHE
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .ok()
            .and_then(|m| {
                m.get(&node.id)
                    .filter(|(ts, _)| ts.elapsed() < CLIENTS_CACHE_TTL)
                    .map(|(_, list)| list)
                    .cloned()
            })
    } else {
        None
    };

    for attempt in 0..2u8 {
        status = XuiStatus {
            xray_state: "unknown".to_string(),
            ..Default::default()
        };
        let route = panel_tunnel::resolve(node).await;
        status.panel_transport = route.transport.as_str().to_string();
        if route.transport == PanelTransport::Paused {
            status.error = Some(route.error.unwrap_or_else(|| {
                "SSH 加密隧道重连中：为防面板 Token 明文泄露，已暂停面板 API".to_string()
            }));
            return (status, last_known_clients(&node.id), route.cached_backoff);
        }

        let base = route.base.as_str();
        let cache_key = format!("{}::{}", node.id, base);
        let client = match get_or_create_client(&node.id, &cache_key) {
            Ok(c) => c,
            Err(e) => {
                status.error = Some(e);
                return (status, Vec::new(), false);
            }
        };

        let status_url = format!("{}/panel/api/server/status", base);
        let legacy_status_url = format!("{}/server/status", base);
        let inbounds_url = format!("{}/panel/api/inbounds/list", base);
        let onlines_url = format!("{}/panel/api/inbounds/onlines", base);

        let use_cookie_only = COOKIE_ONLY_SESSIONS
            .get_or_init(|| Mutex::new(HashSet::new()))
            .lock()
            .ok()
            .is_some_and(|s| s.contains(&cache_key));

        let mut active_token = if use_cookie_only {
            None
        } else {
            secrets
                .api_token
                .as_deref()
                .filter(|s| !s.trim().is_empty())
        };

        let need_clients = cached_clients.is_none();
        let warm = is_session_warm(&cache_key);

        let (first_try, prefetched_clients) = if need_clients && warm {
            let (st, onl, inb) = tokio::join!(
                fetch_authed_json(&client, &status_url, false, active_token),
                fetch_authed_json(&client, &onlines_url, true, active_token),
                fetch_authed_json(&client, &inbounds_url, false, active_token)
            );
            (st, Some((onl, inb)))
        } else {
            (
                fetch_authed_json(&client, &status_url, false, active_token).await,
                None,
            )
        };

        let over_tunnel = route.transport == PanelTransport::SshTunnel;
        let can_retry_tunnel = attempt == 0 && over_tunnel && route.reused;
        let mut tunnel_dropped = false;
        let mut used_fallback_login = false;
        let status_json = match first_try {
            Ok(v) => {
                mark_session_warm(&cache_key, true);
                Ok(v)
            }
            Err(err @ FetchErr::Transport(_)) => {
                mark_session_warm(&cache_key, false);
                if over_tunnel {
                    tunnel_dropped = true;
                    panel_tunnel::reset(&node.id).await;
                }
                Err(err.into_message(over_tunnel))
            }
            Err(FetchErr::Api(first_err)) => {
                mark_session_warm(&cache_key, false);
                if let (Some(user), Some(pass)) = (
                    node.panel_username.as_deref(),
                    secrets.panel_password.as_deref(),
                ) {
                    if let Err(login_err) = login_with_cookie(&client, base, user, pass).await {
                        if matches!(login_err, FetchErr::Transport(_)) && over_tunnel {
                            tunnel_dropped = true;
                            panel_tunnel::reset(&node.id).await;
                        }
                        Err(login_err.into_message(over_tunnel))
                    } else {
                        used_fallback_login = true;
                        active_token = None;
                        let retry = match fetch_authed_json(&client, &status_url, false, None).await
                        {
                            Ok(v) => Ok(v),
                            Err(err @ FetchErr::Transport(_)) => Err(err),
                            Err(_) => {
                                fetch_authed_json(&client, &legacy_status_url, true, None).await
                            }
                        };
                        if retry.is_ok() {
                            mark_session_warm(&cache_key, true);
                            if let Ok(mut s) = COOKIE_ONLY_SESSIONS
                                .get_or_init(|| Mutex::new(HashSet::new()))
                                .lock()
                            {
                                s.insert(cache_key.clone());
                            }
                        } else if matches!(retry, Err(FetchErr::Transport(_))) && over_tunnel {
                            tunnel_dropped = true;
                            panel_tunnel::reset(&node.id).await;
                        }
                        retry.map_err(|e| e.into_message(over_tunnel))
                    }
                } else {
                    Err(first_err)
                }
            }
        };

        if tunnel_dropped && can_retry_tunnel {
            continue;
        }

        match status_json {
            Ok(val) => parse_status_obj(&mut status, &val),
            Err(e) => {
                status.error = Some(e);
                let clients = last_known_clients(&node.id);
                return (status, clients, false);
            }
        }

        if let Some(fresh_cached) = cached_clients {
            if fresh_cached
                .iter()
                .all(|c| c.up_bytes.saturating_add(c.down_bytes) == 0)
            {
                status.host_monthly_bytes = vnstat::fetch_cycle_bytes(node, false).await;
            }
            return (status, fresh_cached, false);
        }

        let (online_res, inbounds_res) = match (prefetched_clients, used_fallback_login) {
            (Some(pair), false) => pair,
            _ => {
                tokio::join!(
                    fetch_authed_json(&client, &onlines_url, true, active_token),
                    fetch_authed_json(&client, &inbounds_url, false, active_token)
                )
            }
        };

        if inbounds_res.is_err() {
            let cached = last_known_clients(&node.id);
            if cached
                .iter()
                .all(|c| c.up_bytes.saturating_add(c.down_bytes) == 0)
            {
                status.host_monthly_bytes = vnstat::fetch_cycle_bytes(node, false).await;
            }
            return (status, cached, false);
        }
        let clients = parse_clients(
            node,
            online_res.map_err(|e| e.into_message(over_tunnel)),
            inbounds_res.map_err(|e| e.into_message(over_tunnel)),
        );
        if let Ok(mut m) = CLIENTS_CACHE
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
        {
            m.insert(node.id.clone(), (Instant::now(), clients.clone()));
        }
        if clients
            .iter()
            .all(|c| c.up_bytes.saturating_add(c.down_bytes) == 0)
        {
            status.host_monthly_bytes = vnstat::fetch_cycle_bytes(node, force_slow).await;
        }

        return (status, clients, false);
    }

    (status, last_known_clients(&node.id), false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distinguishes_empty_inbounds_from_invalid_envelopes() {
        let empty = serde_json::json!({"success":true,"obj":[]});
        assert!(validate_envelope(&empty, false).is_ok());
        assert!(validate_envelope(&empty, true).is_err());
        assert!(validate_envelope(&serde_json::json!({"success":false,"obj":[]}), false).is_err());
        assert_eq!(FetchErr::Transport("请求超时").into_message(true), "SSH 面板隧道连接中断，正在自动重连");
        assert_eq!(FetchErr::Transport("请求超时").into_message(false), "面板连接失败（请求超时）");
    }

    #[test]
    fn panel_is_monitored_distinguishes_lite_unconfigured_and_offline_panels() {
        assert!(!panel_is_monitored(&XuiStatus { panel_transport: "none".into(), ..Default::default() }));
        assert!(!panel_is_monitored(&XuiStatus::default()));
        assert!(panel_is_monitored(&XuiStatus { panel_transport: "ssh-tunnel".into(), connected: true, ..Default::default() }));
        assert!(panel_is_monitored(&XuiStatus { panel_transport: "paused".into(), connected: false, ..Default::default() }));
    }

    #[test]
    fn client_links_use_one_path_segment_and_never_inherit_query_credentials() {
        let client_link = |path: &str, id: &str| {
            let node: NodeConfig = serde_json::from_value(serde_json::json!({
                "id":"n1","host":"example.invalid","subUrl":format!("https://example.invalid{path}")
            })).unwrap();
            let settings = serde_json::json!({"clients":[{"email":"test", "subId":id}]});
            let inbounds = serde_json::json!({"obj":[{"settings":settings.to_string(),"clientStats":[{"email":"test"}]}]});
            parse_clients(&node, Err(String::new()), Ok(inbounds)).remove(0).sub_url
        };
        assert!(client_link("/sub/owner/", "guest").is_some_and(|url| url.ends_with("/sub/guest")));
        assert!(client_link("/sub/owner//", "guest").is_none());
        assert!(client_link("/sub?key=owner", "guest").is_none());
        assert!(client_link("/sub/owner", "../other").is_none());
        assert!(client_link("/sub/owner", "  ").is_none());
        assert!(client_link("/", "guest").is_none());
    }

    #[test]
    fn disabled_or_ambiguous_clients_do_not_receive_links() {
        let node: NodeConfig = serde_json::from_value(serde_json::json!({
            "id":"n1","host":"example.invalid","subUrl":"https://example.invalid/sub/owner"
        })).unwrap();
        let inbound = |email: &str, sub_id: &str, enabled: bool| {
            let settings = serde_json::json!({"clients":[{"email":email, "subId":sub_id, "enable":enabled}]});
            serde_json::json!({"settings":settings.to_string(), "clientStats":[{"email":email, "enable":true}]})
        };
        let inbounds = serde_json::json!({"obj":[
            inbound("disabled", "one", false),
            inbound("shared", "a", true), inbound("shared", "b", true), inbound("shared", "a", true)
        ]});
        let clients = parse_clients(&node, Err(String::new()), Ok(inbounds));
        assert_eq!(clients.len(), 2);
        assert!(!clients[0].enable);
        assert!(clients.iter().all(|client| client.sub_url.is_none() && client.sub_id.is_none()));
    }

    #[test]
    fn link_checks_include_inbounds_without_stats_and_do_not_expose_ids() {
        let node: NodeConfig = serde_json::from_value(serde_json::json!({
            "id":"n1","host":"example.invalid","subUrl":"https://example.invalid/sub/owner"
        })).unwrap();
        let data = serde_json::json!({"obj":[
            {"settings":{"clients":[{"email":"Shared","subId":"example-one"}]},
             "clientStats":[{"email":"Shared","up":10}]},
            {"enable":false,"settings":{"clients":[{"email":"Shared","subId":"example-two"}]}},
            {"settings":{"clients":[{"email":"Shared"},{"email":"Shared","subId":"../bad"}]}},
            {"clientStats":[{"email":"Shared","up":8}]}
        ]});
        let client = parse_clients(&node, Err(String::new()), Ok(data)).remove(0);
        assert!(client.enable && client.sub_url.is_none() && client.sub_id.is_none());
        assert_eq!(client.up_bytes, 10);
        let checks = &client.link_checks;
        assert_eq!((checks.inbounds, checks.disabled, checks.distinct), (3, 1, 3));
        assert_eq!((checks.missing, checks.invalid, checks.unmatched), (1, 1, 1));
        assert!(checks.base_valid);
        assert!(!serde_json::to_string(checks).unwrap().contains("example"));
    }

    #[test]
    fn failed_refresh_revokes_links_until_new_inbounds_arrive() {
        let id = "stale-client-test";
        let client: ClientQuota = serde_json::from_value(serde_json::json!({
            "email":"Shared", "enable":true, "online":false, "resetDay":1,
            "upBytes":17, "downBytes":0, "totalBytes":0,
            "subUrl":"https://example.invalid/sub/sample", "subId":"sample"
        })).unwrap();
        let cache = CLIENTS_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
        cache.lock().unwrap().insert(id.into(), (Instant::now(), vec![client]));
        let fallback = last_known_clients(id);
        assert_eq!(fallback[0].up_bytes, 17);
        let (_, stored) = cache.lock().unwrap().remove(id).unwrap();
        assert!(stored[0].link_checks.stale);
        assert!(stored[0].sub_url.is_none() && stored[0].sub_id.is_none());
    }

    #[test]
    fn parse_clients_deduplicates_shared_email_across_inbounds() {
        let node: NodeConfig = serde_json::from_value(serde_json::json!({
            "id": "n1", "host": "203.0.113.10", "subUrl": "https://host:2096/sub/abc", "resetDay": 3
        })).unwrap();
        let inbounds = serde_json::json!({"success": true, "obj": [
            {"settings": r#"{"clients":[{"email":"Shared","subId":"abc","reset":3}]}"#,
             "clientStats": [{"email":"Shared","enable":true,"up":100,"down":200,"total":800,"reset":3}]},
            {"settings": r#"{"clients":[{"email":"Shared","subId":"abc","reset":3}]}"#,
             "clientStats": [{"email":"Shared","enable":true,"up":100,"down":200,"total":800,"reset":3}]}
        ]});
        let list = parse_clients(&node, Ok(serde_json::json!({"obj":["Shared"]})), Ok(inbounds));
        assert_eq!(list.len(), 1);
        assert_eq!((list[0].up_bytes, list[0].down_bytes, list[0].online), (100, 200, true));
        assert_eq!(list[0].sub_url.as_deref(), Some("https://host:2096/sub/abc"));
    }
}
