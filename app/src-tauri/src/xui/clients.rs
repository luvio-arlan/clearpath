use super::u64_at;
use crate::models::{ClientQuota, LinkChecks, NodeConfig};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

fn valid_sub_id(id: &str) -> bool {
    !id.is_empty()
        && !matches!(id, "." | "..")
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_~.".contains(&c))
}

// 只有路径末段是订阅 ID 时才能推导专属链接，不能把主机的查询凭据带给其他客户端。
fn subscription_base(base: Option<&str>) -> Option<reqwest::Url> {
    let mut url = reqwest::Url::parse(base?).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || url.query().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() == "/"
        || url.path().contains("//")
    {
        return None;
    }
    url.set_fragment(None);
    Some(url)
}

fn client_link(base: Option<&reqwest::Url>, id: &str) -> Option<String> {
    if !valid_sub_id(id) {
        return None;
    }
    let mut url = base?.clone();
    url.path_segments_mut().ok()?.pop_if_empty().pop().push(id);
    Some(url.into())
}

pub(super) fn parse_clients(
    node: &NodeConfig,
    online_res: Result<Value, String>,
    inbounds_res: Result<Value, String>,
) -> Vec<ClientQuota> {
    let mut online_set: HashSet<String> = HashSet::new();
    if let Ok(online_val) = online_res {
        if let Some(arr) = online_val.get("obj").and_then(|v| v.as_array()) {
            for email in arr {
                if let Some(s) = email.as_str() {
                    online_set.insert(s.to_string());
                }
            }
        }
    }

    let parse_reset = |v: &Value, fallback: u32| {
        v.get("reset")
            .and_then(Value::as_u64)
            .and_then(|n| u32::try_from(n).ok())
            .filter(|&d| d > 0)
            .unwrap_or(fallback)
    };

    #[derive(Default)]
    struct Evidence {
        ids: HashSet<String>,
        checks: LinkChecks,
    }

    let mut evidence: HashMap<String, Evidence> = HashMap::new();
    let mut clients: Vec<ClientQuota> = Vec::new();
    let mut seen_email: HashMap<String, usize> = HashMap::new();
    let Ok(data) = inbounds_res else {
        return clients;
    };
    let Some(arr) = data.get("obj").and_then(Value::as_array) else {
        return clients;
    };
    let base = subscription_base(node.sub_url.as_deref());
    for inbound in arr {
        let active = inbound["enable"].as_bool().unwrap_or(true);
        let settings = &inbound["settings"];
        let decoded = settings
            .as_str()
            .and_then(|s| serde_json::from_str::<Value>(s).ok());
        let settings = decoded.as_ref().unwrap_or(settings);
        let mut meta = HashMap::new();
        let mut disabled = HashSet::new();
        // 即使某个入站没有统计行，也要纳入归属检查。
        for c in settings["clients"].as_array().into_iter().flatten() {
            let Some(email) = c["email"].as_str().filter(|s| !s.trim().is_empty()) else {
                continue;
            };
            let ev = evidence.entry(email.to_owned()).or_default();
            if meta.insert(email, parse_reset(c, node.reset_day)).is_none() {
                ev.checks.inbounds += 1;
            }
            if !active || c["enable"].as_bool() == Some(false) {
                disabled.insert(email);
            }
            match c["subId"].as_str() {
                None | Some("") => ev.checks.missing += 1,
                Some(id) => {
                    if !valid_sub_id(id) {
                        ev.checks.invalid += 1;
                    }
                    ev.ids.insert(id.to_owned());
                }
            }
        }
        let stats = inbound["clientStats"].as_array().into_iter().flatten();
        for stat in stats.clone() {
            if stat["enable"].as_bool() == Some(false) {
                if let Some(email) = stat["email"].as_str() {
                    disabled.insert(email);
                }
            }
        }
        for email in &disabled {
            evidence
                .entry((*email).to_string())
                .or_default()
                .checks
                .disabled += 1;
        }
        for stat in stats {
            let raw_email = stat["email"].as_str().filter(|s| !s.trim().is_empty());
            let email = raw_email.unwrap_or("unknown");
            let reset = meta.get(email).filter(|_| raw_email.is_some());
            if reset.is_none() {
                evidence
                    .entry(email.to_owned())
                    .or_default()
                    .checks
                    .unmatched += 1;
            }
            let enable = active && !disabled.contains(email);
            let reset_day = parse_reset(stat, reset.copied().unwrap_or(node.reset_day));
            let up = u64_at(stat, "up");
            let down = u64_at(stat, "down");
            let total = u64_at(stat, "total");
            if let Some(&idx) = raw_email.and_then(|e| seen_email.get(e)) {
                let cur = &mut clients[idx];
                cur.enable |= enable;
                cur.up_bytes = cur.up_bytes.max(up);
                cur.down_bytes = cur.down_bytes.max(down);
                cur.total_bytes = cur.total_bytes.max(total);
                if cur.reset_day == node.reset_day {
                    cur.reset_day = reset_day;
                }
            } else {
                if raw_email.is_some() {
                    seen_email.insert(email.to_owned(), clients.len());
                }
                clients.push(ClientQuota {
                    online: online_set.contains(email),
                    email: email.to_owned(),
                    enable,
                    up_bytes: up,
                    down_bytes: down,
                    total_bytes: total,
                    reset_day,
                    sub_id: None,
                    sub_url: None,
                    link_checks: LinkChecks::default(),
                });
            }
        }
    }
    for client in &mut clients {
        let Some(ev) = evidence.get(&client.email) else {
            continue;
        };
        let checks = &mut client.link_checks;
        checks.clone_from(&ev.checks);
        checks.base_valid = base.is_some();
        checks.distinct = ev.ids.len();
        if client.enable
            && checks.disabled == 0
            && checks.unmatched == 0
            && checks.missing == 0
            && checks.invalid == 0
            && checks.distinct == 1
        {
            if let Some(id) = ev.ids.iter().next() {
                client.sub_url = client_link(base.as_ref(), id);
                client.sub_id = Some(id.clone());
            }
        }
    }
    clients
}
