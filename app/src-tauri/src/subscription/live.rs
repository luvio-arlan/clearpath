use super::models::{effective_user_info, StoredSubscriptionMeta, SubscriptionLive};
use super::parser;
use crate::demo::DEMO_NODE_ID;
use crate::metrics::{compute_health_score_with_streak, compute_smoothed_rtt, since_epoch};
use crate::mihomo::proxies::{self, ActiveRoute};
use crate::models::{LocalShieldStatus, NodeState, TelemetryPoint, TelemetrySnapshot, XuiStatus};
use crate::state::CockpitState;
use crate::storage;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

pub(crate) const HISTORY_KEY: &str = "subscription-live";
const DELAY_CACHE_TTL: Duration = Duration::from_secs(15);

type DelayCacheEntry = (String, u64, Instant, Option<f64>);
static DELAY_CACHE: OnceLock<Mutex<Option<DelayCacheEntry>>> = OnceLock::new();

pub fn invalidate_delay_cache() {
    if let Some(slot) = DELAY_CACHE.get() {
        if let Ok(mut guard) = slot.lock() {
            *guard = None;
        }
    }
}

/// 返回 (最近实测值, 是否本次新测)。
async fn cached_leaf_delay(leaf: &str, state: &CockpitState) -> (Option<f64>, bool) {
    let epoch = state.engine.net_epoch();
    let slot = DELAY_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = slot.lock() {
        if let Some((cached_leaf, cached_epoch, at, val)) = guard.as_ref() {
            if *cached_epoch == epoch && cached_leaf == leaf && at.elapsed() < DELAY_CACHE_TTL {
                return (*val, false);
            }
        }
    }
    let val = proxies::delay_of(leaf).await;
    if let Ok(mut guard) = slot.lock() {
        if state.engine.net_epoch() == epoch {
            *guard = Some((leaf.to_string(), epoch, Instant::now(), val));
        }
    }
    (val, true)
}

pub fn pick_profile<'a>(
    metas: &'a [StoredSubscriptionMeta],
    running: Option<&str>,
    remembered: Option<&str>,
) -> Option<&'a StoredSubscriptionMeta> {
    let usable = |m: &&StoredSubscriptionMeta| m.node_count > 0 || m.format == "clash";
    let by_id = |id: Option<&str>| {
        id.and_then(|id| metas.iter().find(|m| m.id == id && usable(m)))
    };
    by_id(running)
        .or_else(|| by_id(remembered))
        .or_else(|| metas.iter().find(|m| usable(m)))
}

fn connected_leaf(catalog: &ActiveRoute) -> Option<&str> {
    catalog.leaf.as_deref().filter(|name| catalog.connected && !crate::mihomo::is_non_proxy_outbound(name))
}

fn live_from(meta: &StoredSubscriptionMeta, catalog: &ActiveRoute) -> SubscriptionLive {
    let proxy_flag = catalog
        .leaf
        .as_deref()
        .map(|leaf| parser::infer_flag_and_city(leaf, "").0)
        .unwrap_or_else(|| "🌐".into());
    SubscriptionLive {
        profile_id: meta.id.clone(),
        profile_name: meta.name.clone(),
        node_count: meta.node_count,
        user_info: effective_user_info(meta.user_info.as_ref(), meta.quota_override.as_ref()),
        mihomo_connected: catalog.connected,
        selected: catalog.now.clone(),
        proxy_name: catalog.leaf.clone(),
        proxy_flag,
        delay_ms: connected_leaf(catalog).and(catalog.delay_ms),
    }
}

pub async fn peek_live(
    state: &CockpitState,
    shield: &LocalShieldStatus,
) -> Option<SubscriptionLive> {
    let metas = tokio::task::spawn_blocking(storage::load_subscriptions_meta)
        .await
        .ok()?;
    let engine = state.engine.snapshot().await;
    let remembered = state.settings.read().await.engine_profile_id.clone();
    let meta = pick_profile(&metas, engine.profile_id.as_deref(), remembered.as_deref())?;
    let catalog = if shield.mihomo_connected {
        proxies::active_route().await
    } else {
        ActiveRoute::default()
    };
    Some(peek_with_delay(meta, &catalog, &shield.mode, |leaf| cached_leaf_delay(leaf, state)).await)
}

async fn peek_with_delay<'a, F: std::future::Future<Output = (Option<f64>, bool)>>(
    meta: &StoredSubscriptionMeta,
    catalog: &'a ActiveRoute,
    mode: &str,
    probe: impl FnOnce(&'a str) -> F,
) -> SubscriptionLive {
    let mut live = live_from(meta, catalog);
    // 热重载可能清空内核测速历史，VPS 看板也需要本机出口的延迟。
    if mode.eq_ignore_ascii_case("direct") {
        live.delay_ms = None;
    } else if live.delay_ms.unwrap_or_default() == 0 {
        if let Some(leaf) = connected_leaf(catalog) {
            let (delay, _) = probe(leaf).await;
            if let Some(ms) = delay {
                live.delay_ms = Some(ms.round() as u32);
            }
        }
    }
    live
}

pub async fn build_snapshot(
    state: &CockpitState,
    shield: &LocalShieldStatus,
) -> Option<TelemetrySnapshot> {
    let metas = tokio::task::spawn_blocking(storage::load_subscriptions_meta)
        .await
        .ok()?;
    let engine = state.engine.snapshot().await;
    let remembered = state.settings.read().await.engine_profile_id.clone();
    let meta = pick_profile(&metas, engine.profile_id.as_deref(), remembered.as_deref())?;

    let mut catalog = if shield.mihomo_connected {
        proxies::active_route().await
    } else {
        ActiveRoute::default()
    };
    let is_direct = shield.mode.eq_ignore_ascii_case("direct")
        || catalog.leaf.as_deref().is_some_and(crate::mihomo::is_direct_outbound);
    let (rtt_ms, fresh) = match connected_leaf(&catalog) {
        Some(leaf) if !is_direct => cached_leaf_delay(leaf, state).await,
        _ => (None, false),
    };
    if fresh && rtt_ms.is_some() {
        // 新样本已写入内核历史，重读目录让托盘/弹窗与线路列表同用平滑后的延迟。
        let next = proxies::active_route().await;
        if next.connected && next.leaf == catalog.leaf {
            catalog = next;
        }
    }
    let mut shield = shield.clone();
    if let Some(leak) = state
        .latest_leak
        .read()
        .await
        .clone()
        .filter(|l| l.node_id.is_none())
    {
        shield.apply_exit(&leak);
        shield.dns_leak = leak.dns_leak;
        shield.dns_summary = leak.dns_summary;
    }
    let xui = XuiStatus {
        panel_transport: "none".into(),
        ..Default::default()
    };
    let now_ms = crate::clock::now_ms();

    let (history, display_rtt, jitter_ms, packet_loss_pct, health_score, health_status) = if catalog.connected {
        let mut store = state.history.write().await;
        let (hist, jitter, loss) = store.record_real(
            HISTORY_KEY,
            TelemetryPoint {
                ts: now_ms,
                rtt_ms,
                rtt_method: rtt_ms.map(|_| "proxy-delay".to_string()),
                node_state: Some(if rtt_ms.is_some() || is_direct {
                    NodeState::Online
                } else {
                    NodeState::Degraded
                }),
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
        (hist, smoothed, jitter, loss, score, status)
    } else {
        let store = state.history.read().await;
        let (hist, jitter, loss, _, _) = store.peek_snapshot_metrics(HISTORY_KEY);
        (hist, rtt_ms, jitter, loss, 0, "idle".to_string())
    };

    Some(TelemetrySnapshot {
        node_id: DEMO_NODE_ID.to_string(),
        timestamp: now_ms,
        health_score,
        health_status,
        node_state: if rtt_ms.is_some() || is_direct {
            NodeState::Online
        } else {
            NodeState::Degraded
        },
        rtt_ms: display_rtt,
        rtt_method: rtt_ms.map(|_| "proxy-delay".to_string()),
        jitter_ms,
        packet_loss_pct,
        xui,
        clients: Vec::new(),
        local_shield: shield,
        history,
        subscription: Some({
            let live = live_from(meta, &catalog);
            SubscriptionLive {
                delay_ms: rtt_ms.map(|v| live.delay_ms.filter(|d| *d > 0).unwrap_or(v.round() as u32)),
                ..live
            }
        }),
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
            format: "uri".into(),
            node_count: nodes,
            rule_count: 0,
            group_count: 0,
            user_info: None,
            quota_override: None,
            updated_at: String::new(),
            update_interval_hours: None,
            last_error: None,
        }
    }

    #[test]
    fn running_profile_wins_and_empty_profiles_are_skipped() {
        let metas = [meta("a", 0), meta("b", 3), meta("c", 5)];
        assert_eq!(
            pick_profile(&metas, Some("c"), Some("b")).map(|m| m.id.as_str()),
            Some("c")
        );
        assert_eq!(
            pick_profile(&metas, None, Some("b")).map(|m| m.id.as_str()),
            Some("b")
        );
        assert_eq!(
            pick_profile(&metas, Some("a"), Some("gone")).map(|m| m.id.as_str()),
            Some("b")
        );
        assert!(pick_profile(&[meta("a", 0)], None, None).is_none());
    }

    #[tokio::test]
    async fn vps_view_probes_missing_delay_only_after_leaving_direct() {
        let catalog = ActiveRoute {
            connected: true,
            leaf: Some("alpha".into()),
            ..Default::default()
        };
        let profile = meta("b", 3);
        let direct = peek_with_delay(&profile, &catalog, "direct", |_| async { panic!("直连不测速") }).await;
        assert_eq!(direct.delay_ms, None);
        for name in ["DIRECT", "direct-v4", "REJECT-DROP", "PASS", "COMPATIBLE"] {
            let local = ActiveRoute { connected: true, leaf: Some(name.into()), ..Default::default() };
            let live = peek_with_delay(&profile, &local, "rule", |_| async { panic!("non-proxy leaf was probed") }).await;
            assert_eq!(live.delay_ms, None);
        }
        let live = peek_with_delay(&profile, &catalog, "rule", |leaf| async move {
            assert_eq!(leaf, "alpha");
            (Some(42.0), true)
        }).await;
        assert_eq!(live.delay_ms, Some(42));
    }

    #[test]
    fn live_state_names_the_actual_exit_node() {
        let mut catalog = ActiveRoute {
            connected: true,
            now: Some("⚡ 自动测速".into()),
            leaf: Some("🇯🇵 东京 01".into()),
            delay_ms: Some(47),
        };
        let live = live_from(&meta("b", 3), &catalog);
        assert_eq!(
            (live.proxy_flag.as_str(), live.selected.as_deref()),
            ("🇯🇵", Some("⚡ 自动测速"))
        );
        assert!(live.mihomo_connected);
        assert_eq!(live.delay_ms, Some(47));
        catalog.connected = false;
        assert_eq!(live_from(&meta("b", 3), &catalog).delay_ms, None);
        catalog.connected = true;
        let other = ActiveRoute { leaf: Some("DIRECT".into()), ..catalog };
        assert_eq!(live_from(&meta("b", 3), &other).delay_ms, None);
        assert_eq!(
            live_from(&meta("b", 3), &ActiveRoute::default()).proxy_flag,
            "🌐"
        );
    }
}
