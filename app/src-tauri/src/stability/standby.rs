use crate::local_probe;
use crate::models::{NodeConfig, NodeState, TelemetryPoint, XuiStatus};
use crate::poller::{flush_telemetry_stores, resumed_from_sleep, RESUME_SETTLE};
use crate::stability::{self, StabilitySample};
use crate::state::CockpitState;
use crate::storage;
use std::sync::Arc;
use std::time::Duration;
use tauri::AppHandle;

const STANDBY_POLL_SECS: u64 = 60;
const STANDBY_PACING: Duration = Duration::from_millis(150);

pub(crate) fn select_standby_nodes(nodes: &[NodeConfig], active_id: Option<&str>) -> Vec<NodeConfig> {
    if nodes.len() <= 1 {
        return Vec::new();
    }
    let active = active_id.or_else(|| nodes.first().map(|n| n.id.as_str()));
    nodes.iter().filter(|n| Some(n.id.as_str()) != active).cloned().collect()
}

pub(crate) fn spawn(app: AppHandle, state: Arc<CockpitState>) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(8)).await;
        let mut last_wall = crate::clock::now_ms();
        loop {
            let now_wall = crate::clock::now_ms();
            if crate::platform::power::is_system_asleep() {
                last_wall = now_wall;
                tokio::time::sleep(Duration::from_secs(STANDBY_POLL_SECS)).await;
                continue;
            }
            if resumed_from_sleep(last_wall, now_wall, STANDBY_POLL_SECS)
                || crate::platform::power::in_resume_grace(now_wall, 15_000)
            {
                tokio::time::sleep(RESUME_SETTLE).await;
            }
            if !crate::platform::power::is_system_asleep() {
                poll_standby_nodes_once(&app, &state).await;
            }
            last_wall = crate::clock::now_ms();
            tokio::time::sleep(Duration::from_secs(STANDBY_POLL_SECS)).await;
        }
    });
}

async fn poll_standby_nodes_once(app: &AppHandle, state: &CockpitState) {
    if state.settings.read().await.demo_mode {
        return;
    }
    let standby = {
        let nodes = state.nodes.read().await;
        let active_id = state.active_node_id.read().await;
        select_standby_nodes(&nodes, active_id.as_deref())
    };
    if standby.is_empty() {
        return;
    }

    let unmonitored_xui = XuiStatus::default();
    let mut cached_local_offline: Option<bool> = None;

    for (idx, node) in standby.into_iter().enumerate() {
        if crate::platform::power::is_system_asleep()
            || crate::platform::power::in_resume_grace(crate::clock::now_ms(), 15_000)
        {
            break;
        }
        if idx > 0 {
            tokio::time::sleep(STANDBY_PACING).await;
        }
        let outcome = local_probe::probe_real_rtt_confirmed(&node).await;
        let rtt_ms = outcome.sample.map(|s| s.ms);
        let rtt_method = outcome.sample.map(|s| s.method.as_str().to_string());
        let local_offline = if rtt_ms.is_none() {
            match cached_local_offline {
                Some(v) => v,
                None => *cached_local_offline.insert(
                    crate::platform::uplink::local_uplink_reachable().await == Some(false),
                ),
            }
        } else {
            false
        };

        let still_standby = {
            let nodes = state.nodes.read().await;
            let active_id = state.active_node_id.read().await;
            let active = active_id.as_deref().or_else(|| nodes.first().map(|n| n.id.as_str()));
            nodes.iter().any(|n| n.id == node.id) && active != Some(node.id.as_str())
        };
        if !still_standby {
            continue;
        }

        let now_ms = crate::clock::now_ms();
        let (raw_state, reason_code, reason_summary) = if local_offline {
            (NodeState::Offline, None, None)
        } else {
            stability::classify_sample(rtt_ms, outcome.failure, &unmonitored_xui, 0)
        };

        let (effective_state, stability_event, stability_persist) = {
            let log_snippet =
                stability::build_log_snippet(now_ms, raw_state, reason_summary.as_deref(), None);
            let mut stab = state.stability.write().await;
            let res = stab.record_sample(
                &node.id,
                StabilitySample {
                    ts: now_ms,
                    poll_interval_secs: STANDBY_POLL_SECS,
                    state: raw_state,
                    rtt_ms,
                    rtt_method: rtt_method.clone(),
                    reason_code,
                    reason_summary: reason_summary.clone(),
                    log_snippet,
                    local_offline,
                },
            );
            if res.state_changed {
                let level = if res.effective_state == NodeState::Online { "info" } else { "warn" };
                let detail = reason_summary.as_deref().unwrap_or("已恢复在线");
                storage::log::record(
                    level,
                    &format!("standby stability -> {}: {detail}", res.effective_state.as_str()),
                );
            }
            let persist = stab
                .take_persist_snapshot(res.state_changed)
                .map(|m| (storage::STABILITY_SAVE.bump(), m));
            (res.effective_state, res.update_event, persist)
        };

        let history_persist = if local_offline {
            None
        } else {
            let mut store = state.history.write().await;
            store.record_minute_bucket(
                &node.id,
                &TelemetryPoint {
                    ts: now_ms,
                    rtt_ms,
                    rtt_method,
                    node_state: Some(effective_state),
                    vps_down_bps: 0,
                    vps_up_bps: 0,
                    xui_connected: None,
                    local_down_bps: 0,
                    local_up_bps: 0,
                },
            );
            store
                .take_persist_snapshot(false)
                .map(|b| (storage::HISTORY_SAVE.bump(), b))
        };

        flush_telemetry_stores(app, history_persist, stability_persist, stability_event);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(id: &str) -> NodeConfig {
        serde_json::from_value(serde_json::json!({"id": id, "host": "203.0.113.10"})).unwrap()
    }

    #[test]
    fn select_standby_nodes_skips_active_and_noop_on_single_node() {
        let one = vec![node("a")];
        assert!(select_standby_nodes(&one, Some("a")).is_empty());
        assert!(select_standby_nodes(&one, None).is_empty());

        let two = vec![node("a"), node("b"), node("c")];
        let ids: Vec<String> = select_standby_nodes(&two, Some("b")).into_iter().map(|n| n.id).collect();
        assert_eq!(ids, vec!["a", "c"]);
        let fallback_ids: Vec<String> = select_standby_nodes(&two, None).into_iter().map(|n| n.id).collect();
        assert_eq!(fallback_ids, vec!["b", "c"]);
    }

    #[test]
    fn standby_minute_bucket_records_24h_stability_without_touching_fine_ring() {
        let mut store = crate::metrics::HistoryStore::empty();
        let ts = 1_700_000_040_000;
        store.record_minute_bucket(
            "standby-1",
            &TelemetryPoint {
                ts,
                rtt_ms: Some(185.0),
                rtt_method: Some("uplink-tcp".into()),
                node_state: Some(NodeState::Online),
                vps_down_bps: 0,
                vps_up_bps: 0,
                xui_connected: None,
                local_down_bps: 0,
                local_up_bps: 0,
            },
        );
        let mins = store.get_24h_minute_buckets("standby-1", ts + 1_000);
        assert_eq!(mins.len(), 1);
        assert_eq!(mins[0].avg_rtt_ms, Some(185.0));
        assert_eq!(mins[0].xui_connected, None);
        assert_eq!(mins[0].online_samples, 1);
        assert!(store.peek_snapshot_metrics("standby-1").0.is_empty());
    }
}
