//! Real telemetry for hostless use: the line comes from the user's subscription through the local
//! core, so latency is measured through the active proxy and no host metrics are invented.
use super::models::{StoredSubscriptionMeta, SubscriptionLive};
use super::parser;
use crate::demo::DEMO_NODE_ID;
use crate::metrics::{compute_health_score_with_streak, compute_smoothed_rtt, since_epoch};
use crate::mihomo::proxies::{self, ProxyCatalog};
use crate::models::{LocalShieldStatus, NodeState, TelemetryPoint, TelemetrySnapshot, XuiStatus};
use crate::state::CockpitState;
use crate::storage;

/// History key; the snapshot itself keeps the hostless slot id so every view follows it.
const HISTORY_KEY: &str = "subscription-live";

/// Running profile, else the remembered one, else the first that has nodes.
pub fn pick_profile<'a>(
    metas: &'a [StoredSubscriptionMeta],
    running: Option<&str>,
    remembered: Option<&str>,
) -> Option<&'a StoredSubscriptionMeta> {
    let by_id = |id: Option<&str>| id.and_then(|id| metas.iter().find(|m| m.id == id && m.node_count > 0));
    by_id(running).or_else(|| by_id(remembered)).or_else(|| metas.iter().find(|m| m.node_count > 0))
}

pub fn live_from(meta: &StoredSubscriptionMeta, catalog: &ProxyCatalog) -> SubscriptionLive {
    let proxy_flag = catalog
        .leaf
        .as_deref()
        .map(|leaf| parser::infer_flag_and_city(leaf, "").0)
        .unwrap_or_else(|| "🌐".into());
    SubscriptionLive {
        profile_id: meta.id.clone(),
        profile_name: meta.name.clone(),
        node_count: meta.node_count,
        user_info: meta.user_info.clone(),
        mihomo_connected: catalog.connected,
        selected: catalog.now.clone(),
        proxy_name: catalog.leaf.clone(),
        proxy_flag,
    }
}

pub async fn build_snapshot(state: &CockpitState, shield: &LocalShieldStatus) -> Option<TelemetrySnapshot> {
    let metas = storage::load_subscriptions_meta();
    let engine = state.engine.snapshot().await;
    let remembered = state.settings.read().await.engine_profile_id.clone();
    let meta = pick_profile(&metas, engine.profile_id.as_deref(), remembered.as_deref())?;

    let catalog = if shield.mihomo_connected { proxies::catalog().await } else { ProxyCatalog::default() };
    let rtt_ms = match catalog.leaf.as_deref() {
        Some(leaf) => proxies::delay_of(leaf).await,
        None => None,
    };
    let mut shield = shield.clone();
    if let Some(leak) = state.latest_leak.read().await.clone().filter(|l| l.node_id.is_none()) {
        shield.exit_ipv4 = leak.exit_ipv4;
        shield.ipv6_leak = leak.ipv6_leak;
    }
    let xui = XuiStatus { panel_transport: "none".into(), ..Default::default() };
    let now_ms = chrono::Utc::now().timestamp_millis();

    let (history, jitter_ms, packet_loss_pct, health_score, health_status) = if catalog.connected {
        let mut store = state.history.write().await;
        let (hist, jitter, loss) = store.record_real(
            HISTORY_KEY,
            TelemetryPoint {
                ts: now_ms,
                rtt_ms,
                rtt_method: rtt_ms.map(|_| "proxy-delay".to_string()),
                node_state: Some(if rtt_ms.is_some() { NodeState::Online } else { NodeState::Degraded }),
                vps_down_bps: 0,
                vps_up_bps: 0,
                xui_connected: None,
                local_down_bps: shield.local_down_bps,
                local_up_bps: shield.local_up_bps,
            },
        );
        let smoothed = compute_smoothed_rtt(since_epoch(&hist, store.rtt_epoch(HISTORY_KEY)), rtt_ms);
        let (raw, _) = compute_health_score_with_streak(smoothed, loss, &xui, &shield, 0);
        let fast = smoothed.is_none() || shield.ipv6_leak == Some(true);
        let (score, status) = store.smooth_health_score(HISTORY_KEY, raw, fast);
        (hist, jitter, loss, score, status)
    } else {
        let store = state.history.read().await;
        let (hist, jitter, loss, _, _) = store.peek_snapshot_metrics(HISTORY_KEY);
        (hist, jitter, loss, 0, "idle".to_string())
    };

    Some(TelemetrySnapshot {
        node_id: DEMO_NODE_ID.to_string(),
        timestamp: now_ms,
        health_score,
        health_status,
        node_state: if rtt_ms.is_some() { NodeState::Online } else { NodeState::Degraded },
        rtt_ms,
        rtt_method: rtt_ms.map(|_| "proxy-delay".to_string()),
        jitter_ms,
        packet_loss_pct,
        xui,
        clients: Vec::new(),
        local_shield: shield,
        history,
        subscription: Some(live_from(meta, &catalog)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta(id: &str, nodes: usize) -> StoredSubscriptionMeta {
        StoredSubscriptionMeta {
            id: id.into(),
            name: format!("订阅 {id}"),
            source_type: "url".into(),
            url: None,
            format: "clash".into(),
            node_count: nodes,
            rule_count: 0,
            group_count: 0,
            user_info: None,
            updated_at: String::new(),
            last_error: None,
        }
    }

    #[test]
    fn running_profile_wins_and_empty_profiles_are_skipped() {
        let metas = [meta("a", 0), meta("b", 3), meta("c", 5)];
        assert_eq!(pick_profile(&metas, Some("c"), Some("b")).map(|m| m.id.as_str()), Some("c"));
        assert_eq!(pick_profile(&metas, None, Some("b")).map(|m| m.id.as_str()), Some("b"));
        assert_eq!(pick_profile(&metas, Some("a"), Some("gone")).map(|m| m.id.as_str()), Some("b"));
        assert!(pick_profile(&[meta("a", 0)], None, None).is_none());
    }

    #[test]
    fn live_state_names_the_actual_exit_node() {
        let catalog = ProxyCatalog {
            connected: true,
            group: Some("🚀 节点选择".into()),
            now: Some("⚡ 自动测速".into()),
            leaf: Some("🇯🇵 东京 01".into()),
            nodes: Vec::new(),
        };
        let live = live_from(&meta("b", 3), &catalog);
        assert_eq!((live.proxy_flag.as_str(), live.selected.as_deref()), ("🇯🇵", Some("⚡ 自动测速")));
        assert!(live.mihomo_connected);
        assert_eq!(live_from(&meta("b", 3), &ProxyCatalog::default()).proxy_flag, "🌐");
    }
}
