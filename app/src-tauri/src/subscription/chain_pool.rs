use super::compose::RELAY_POOL;
use super::models::CustomConfig;
use super::parser::{parse_subscription_content, InternalProxy};
use crate::storage;
use std::collections::HashSet;

/// 链式中转跨订阅取节点：机场中转 + 另购的静态 IP 落地常分属两份订阅，只合成当前订阅会把落地丢掉。
/// 只取启用链路引用、且当前订阅里没有的节点；阻塞读盘，须在 spawn_blocking 中调用。
pub fn load_chain_pool(cfg: &CustomConfig, active_id: Option<&str>, active: &[InternalProxy]) -> Vec<InternalProxy> {
    let own: HashSet<&str> = active.iter().map(|p| p.name.as_str()).collect();
    let mut wanted: HashSet<&str> = cfg
        .chains
        .iter()
        .filter(|c| c.enabled)
        .flat_map(|c| [c.relay.as_str(), c.landing.as_str()])
        .filter(|n| *n != RELAY_POOL && !own.contains(n))
        .collect();
    let mut out = Vec::new();
    for meta in storage::load_subscriptions_meta() {
        if wanted.is_empty() {
            break;
        }
        if Some(meta.id.as_str()) == active_id {
            continue;
        }
        let Ok(parsed) = storage::load_profile_raw(&meta.id).and_then(|raw| parse_subscription_content(&raw)) else {
            continue;
        };
        for p in parsed.proxies {
            if wanted.remove(p.name.as_str()) {
                out.push(p);
            }
        }
    }
    out
}
