use crate::demo;
use crate::inbox;
use crate::jobs::{
    ip_care_due, poll_carriers_once, run_ip_care_once, spawn_auto_audit_if_needed,
    spawn_auto_ip_care_if_needed,
};
use crate::local_probe;
use crate::metrics::{compute_health_score_with_streak, compute_smoothed_rtt, since_epoch};
use crate::mihomo;
use crate::models::{TelemetryPoint, TelemetrySnapshot};
use crate::panel_tunnel;
use crate::state::{self, CockpitState};
use crate::storage;
use crate::tray;
use crate::xui;
use chrono::Utc;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;

const RESUME_GAP_SLACK_MS: i64 = 30_000;
const RESUME_SETTLE: Duration = Duration::from_secs(3);
/// A cached carrier snapshot younger than this is shown as-is on node activation.
const CARRIER_FRESH_MS: i64 = 60_000;

/// Sets `demo_mode`, persisting and broadcasting only when it actually changed.
pub async fn set_demo_mode(app: &AppHandle, state: &CockpitState, demo: bool) {
    let changed = {
        let mut cfg = state.settings.write().await;
        if cfg.demo_mode == demo {
            None
        } else {
            cfg.demo_mode = demo;
            Some(cfg.clone())
        }
    };
    if let Some(snapshot) = changed {
        let _ = app.emit("cockpit://settings-updated", &snapshot);
        let _ = tokio::task::spawn_blocking(move || storage::save_settings(&snapshot)).await;
    }
}

/// Single place that makes `node_id` active (or clears it): re-publishes that node's cached
/// carrier quality and audit report so nothing from the previous node lingers, and starts a fresh
/// carrier probe / auto audit when the cache is missing or stale.
pub async fn activate_node_state(app: &AppHandle, state: &Arc<CockpitState>, node_id: Option<String>) {
    let settings = state.settings.read().await;
    let demo = settings.demo_mode;
    let nodes = state.nodes.read().await;
    if node_id.as_ref().is_some_and(|id| !nodes.iter().any(|n| n.id == *id)) {
        return;
    }
    let active_meta = node_id
        .as_deref()
        .and_then(|id| nodes.iter().find(|n| n.id == id))
        .map(|n| {
            !n.panel_url.trim().is_empty()
                || n.ssh_key_path
                    .as_deref()
                    .is_some_and(|k| !k.trim().is_empty())
        })
        .unwrap_or(false);

    let mut active = state.active_node_id.write().await;
    *active = node_id.clone();
    let cached_carrier = match node_id.as_deref() {
        Some(id) if !demo => state.carrier_history.read().await.get_cached_snapshot(id),
        _ => None,
    };
    {
        let mut latest = state.latest_carrier_quality.write().await;
        *latest = cached_carrier.clone();
    }
    state::emit_to_visible_windows(app, "cockpit://carrier-quality-updated", &cached_carrier);

    let cached_audit = match node_id.as_deref() {
        Some(id) if !demo => state.audit_reports.read().await.get(id).cloned(),
        _ => None,
    };
    {
        let mut latest = state.latest_audit.write().await;
        *latest = cached_audit.clone();
    }
    let _ = app.emit("cockpit://audit-updated", &cached_audit);

    let cached_ip_care = match node_id.as_deref() {
        Some(id) if !demo => state.ip_care_store.read().await.get(id).cloned(),
        _ => None,
    };
    {
        let mut latest = state.latest_ip_care.write().await;
        *latest = cached_ip_care.clone();
    }
    let _ = app.emit("cockpit://ip-care-updated", &cached_ip_care);
    let _ = app.emit("cockpit://active-node-updated", &node_id);
    drop(active);
    drop(nodes);
    drop(settings);

    panel_tunnel::set_active(if demo { None } else { node_id.as_deref() }).await;

    let carrier_stale = cached_carrier.as_ref().is_none_or(|c| {
        Utc::now().timestamp_millis() - c.updated_at > CARRIER_FRESH_MS
    });
    if carrier_stale && (demo || active_meta) {
        let bg_app = app.clone();
        let bg_state = Arc::clone(state);
        tauri::async_runtime::spawn(async move {
            // Waits for an in-flight probe of the previous node instead of skipping, so the new
            // node gets real data right after it instead of up to 60s / 300s later.
            let _ = poll_carriers_once(&bg_app, &bg_state, false).await;
        });
    }
    if cached_audit.is_none() && node_id.is_some() && !demo && active_meta {
        spawn_auto_audit_if_needed(app.clone(), Arc::clone(state), node_id.clone(), 1);
    }
    if cached_ip_care.is_none() && node_id.is_some() && !demo {
        spawn_auto_ip_care_if_needed(app.clone(), Arc::clone(state), node_id, 2);
    }
}

/// Runs a forced slow poll in the background so IPC calls return immediately.
pub fn spawn_forced_poll(app: &AppHandle, state: &Arc<CockpitState>) {
    let bg_app = app.clone();
    let bg_state = Arc::clone(state);
    tauri::async_runtime::spawn(async move {
        poll_once(&bg_app, &bg_state, false, true).await;
    });
}

/// Latest snapshot when it is younger than `max_age_ms` and belongs to the current target node.
pub async fn recent_snapshot(state: &CockpitState, max_age_ms: i64) -> Option<TelemetrySnapshot> {
    let demo = state.settings.read().await.demo_mode;
    let active = state.active_node_id.read().await.clone();
    let snap = state.latest_snapshot.read().await.clone()?;
    let expected = match active {
        Some(id) if !demo => id,
        _ => demo::DEMO_NODE_ID.to_string(),
    };
    let fresh = Utc::now().timestamp_millis() - snap.timestamp < max_age_ms;
    (fresh && snap.node_id == expected).then_some(snap)
}

pub async fn process_inbox(app: &AppHandle, state: &Arc<CockpitState>) -> bool {
    let _change = state.node_change_lock.lock().await;
    let inbox::InboxDrain { imported, rejected } = inbox::drain_inbox_async().await;
    if !rejected.is_empty() {
        let _ = app
            .notification()
            .builder()
            .title("节点交接文件未能导入")
            .body(format!("已隔离为 .invalid：{}", rejected.join("、")))
            .show();
    }
    if imported.is_empty() {
        return false;
    }

    // Credentials / SSH settings may have rotated: drop pooled 3x-ui sessions and tunnels.
    for node in &imported {
        xui::evict_client(&node.id);
        panel_tunnel::forget(&node.id).await;
    }
    let fresh_nodes = tokio::task::spawn_blocking(storage::load_nodes)
        .await
        .unwrap_or_default();
    {
        let mut nodes_guard = state.nodes.write().await;
        *nodes_guard = fresh_nodes.clone();
    }
    let _ = app.emit("cockpit://nodes-updated", &fresh_nodes);
    if let Some(node) = imported.last() {
        set_demo_mode(app, state, false).await;
        activate_node_state(app, state, Some(node.id.clone())).await;
        let _ = app.emit("cockpit://node-imported", node);
        let _ = app
            .notification()
            .builder()
            .title("VPS 节点已自动接入看板")
            .body(format!("{} ({}) 已完成本地安全纳管", node.name, node.host))
            .show();
    }
    true
}

pub async fn poll_once(
    app: &AppHandle,
    state: &CockpitState,
    skip_if_busy: bool,
    force_slow: bool,
) {
    let _poll_guard = if skip_if_busy {
        match state.poll_lock.try_lock() {
            Ok(g) => g,
            Err(_) => return,
        }
    } else {
        state.poll_lock.lock().await
    };

    let settings = state.settings.read().await.clone();
    let active_node = {
        let nodes = state.nodes.read().await;
        let active_id = state.active_node_id.read().await;
        match active_id.as_deref() {
            Some(id) => nodes.iter().find(|n| n.id == id).cloned(),
            None => nodes.first().cloned(),
        }
    };

    let with_connections = state::any_window_visible(app);
    let snapshot = if settings.demo_mode || active_node.is_none() {
        let real_shield = mihomo::probe_local_shield(force_slow, with_connections).await;
        demo::build_demo_snapshot(state, real_shield).await
    } else if let Some(node) = active_node {
        let secrets = storage::load_secrets(&node.id);
        let (rtt_sample, (xui_status, clients), mut shield) = tokio::join!(
            local_probe::probe_real_rtt_confirmed(&node),
            xui::fetch_xui_telemetry(&node, &secrets, force_slow),
            mihomo::probe_local_shield(force_slow, with_connections)
        );

        if let Some(leak) = state.latest_leak.read().await.clone() {
            let matches_current = leak
                .exit_ipv4
                .as_deref()
                .is_some_and(|exit| exit == node.host);
            shield.exit_ipv4 = leak.exit_ipv4;
            shield.ipv6_leak = Some(leak.ipv6_leak);
            shield.matches_vps_ip = Some(matches_current);
        }

        let rtt_ms = rtt_sample.map(|s| s.ms);
        let rtt_method = rtt_sample.map(|s| s.method);
        let now_ms = Utc::now().timestamp_millis();
        let (history_vec, jitter_ms, packet_loss_pct, health_score, health_status, persist_snap) = {
            let mut store = state.history.write().await;
            {
                let mut last = state.last_rtt_method.write().await;
                if let Some(method) = rtt_method {
                    if last.get(&node.id).is_some_and(|prev| *prev != method) {
                        store.mark_rtt_epoch(&node.id, now_ms);
                    }
                    last.insert(node.id.clone(), method);
                }
            }
            let (hist, j, loss) = store.record_real(
                &node.id,
                TelemetryPoint {
                    ts: now_ms,
                    rtt_ms,
                    vps_down_bps: xui_status.net_down_bps,
                    vps_up_bps: xui_status.net_up_bps,
                    local_down_bps: shield.local_down_bps,
                    local_up_bps: shield.local_up_bps,
                },
            );
            let xui_fail_streak = store.record_xui_connectivity(&node.id, xui_status.connected);
            let smoothed_rtt =
                compute_smoothed_rtt(since_epoch(&hist, store.rtt_epoch(&node.id)), rtt_ms);
            let (raw_score, _) = compute_health_score_with_streak(
                smoothed_rtt,
                loss,
                &xui_status,
                &shield,
                xui_fail_streak,
            );
            let fast_react = smoothed_rtt.is_none()
                || (xui_fail_streak >= 2 && xui_status.panel_transport != "none")
                || (xui_status.connected && xui_status.xray_state != "running")
                || shield.ipv6_leak == Some(true);
            let (score, status) = store.smooth_health_score(&node.id, raw_score, fast_react);
            let persist = store.take_persist_snapshot(false);
            (hist, j, loss, score, status, persist)
        };

        if let Some(buckets) = persist_snap {
            tokio::task::spawn_blocking(move || {
                storage::log::warn_on_err("save_history_buckets", storage::save_history_buckets(&buckets));
            });
        }

        TelemetrySnapshot {
            node_id: node.id.clone(),
            timestamp: now_ms,
            health_score,
            health_status,
            rtt_ms,
            rtt_method: rtt_method.map(|m| m.as_str().to_string()),
            jitter_ms,
            packet_loss_pct,
            xui: xui_status,
            clients,
            local_shield: shield,
            history: history_vec,
        }
    } else {
        return;
    };

    // The user may have switched nodes while this tick was in flight: never publish a late
    // snapshot of the previous node under the new node's header (the forced re-poll follows).
    if !settings.demo_mode && snapshot.node_id != demo::DEMO_NODE_ID {
        let still_active = state
            .active_node_id
            .read()
            .await
            .as_deref()
            .is_none_or(|id| id == snapshot.node_id);
        if !still_active {
            return;
        }
    }

    tray::update_tray_title(app, &snapshot, &settings);

    {
        let mut latest = state.latest_snapshot.write().await;
        *latest = Some(snapshot.clone());
    }
    state::emit_to_visible_windows(app, "cockpit://telemetry", &snapshot);
}

pub fn spawn_background_loops(app_handle: AppHandle, state: Arc<CockpitState>) {
    // 1. Dedicated sub-second async inbox watcher (zero blocking I/O, <1s handoff capture even when collapsed)
    let inbox_app = app_handle.clone();
    let inbox_state = Arc::clone(&state);
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(1));
        loop {
            interval.tick().await;
            if process_inbox(&inbox_app, &inbox_state).await {
                poll_once(&inbox_app, &inbox_state, false, true).await;
            }
        }
    });

    let tray_app = app_handle.clone();
    let tray_state = Arc::clone(&state);
    tauri::async_runtime::spawn(async move {
        let mut rx = mihomo::subscribe_live_traffic();
        while rx.changed().await.is_ok() {
            let sample = *rx.borrow();
            let Some(s) = sample else {
                // Traffic stream dropped: refresh the title from a fresh poll instead of a frozen speed.
                tray_state.poll_wake.notify_one();
                continue;
            };
            let rtt_opt = {
                let latest = tray_state.latest_snapshot.read().await;
                let Some(snap) = latest.as_ref() else {
                    // Avoid flashing "OFF" before the initial poll completes
                    continue;
                };
                snap.rtt_ms
            };
            // Borrow the mode under the read guard instead of cloning all settings every second.
            let settings = tray_state.settings.read().await;
            let mode = settings.tray_display.as_str();
            if !cfg!(windows) && (mode == "dot-only" || mode == "rtt-only") {
                continue;
            }
            tray::update_tray_title_values(&tray_app, s.down_bps, rtt_opt, mode);
        }
    });

    // 3. Low-frequency zero-agent 3-carrier quality probe (60s visible / 300s hidden); a window
    //    becoming visible wakes it so stale hidden-cadence data refreshes immediately.
    let carrier_app = app_handle.clone();
    let carrier_state = Arc::clone(&state);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(2)).await;
        let mut last_run: Option<Instant> = None;
        loop {
            let interval = carrier_interval(state::any_window_visible(&carrier_app));
            let elapsed = last_run.map(|t| t.elapsed());
            if elapsed.is_none_or(|e| e >= interval) {
                poll_carriers_once(&carrier_app, &carrier_state, true).await;
                last_run = Some(Instant::now());
                continue;
            }
            let remaining = interval.saturating_sub(elapsed.unwrap_or_default());
            tokio::select! {
                _ = tokio::time::sleep(remaining) => {}
                _ = carrier_state.carrier_wake.notified() => {}
            }
        }
    });

    // 3b. Run kernel compliance audit automatically once per unrecorded node and persist its timestamp
    spawn_auto_audit_if_needed(app_handle.clone(), Arc::clone(&state), None, 3);

    // 3c. Silent daily IP care patrol (checks every 60 minutes whether active node is due >= 24h)
    let care_app = app_handle.clone();
    let care_state = Arc::clone(&state);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(6)).await;
        loop {
            let (enabled, demo, active_id) = {
                let cfg = care_state.settings.read().await;
                let id = care_state.active_node_id.read().await.clone();
                (cfg.ip_care_daily_check, cfg.demo_mode, id)
            };
            if enabled && !demo {
                if let Some(id) = active_id {
                    let due = {
                        let store = care_state.ip_care_store.read().await;
                        let now_ms = Utc::now().timestamp_millis();
                        ip_care_due(store.get(&id), now_ms)
                    };
                    if due {
                        let _ = run_ip_care_once(&care_app, &care_state, Some(id), true).await;
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(3600)).await;
        }
    });

    // 3d. Silent periodic release patrol (every 6h wall-clock, notifies once per version when collapsed)
    crate::updater::spawn_periodic_check(app_handle.clone(), Arc::clone(&state));

    tauri::async_runtime::spawn(async move {
        poll_once(&app_handle, &state, false, true).await;
        let mut last_tick_wall = Utc::now().timestamp_millis();
        loop {
            let (active_secs, idle_secs) = {
                let settings = state.settings.read().await;
                (settings.poll_active_secs, settings.poll_idle_secs)
            };
            let sleep_secs = if state::any_window_visible(&app_handle) {
                active_secs
            } else {
                idle_secs
            };
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(sleep_secs)) => {}
                _ = state.poll_wake.notified() => {}
            }
            let now_wall = Utc::now().timestamp_millis();
            if resumed_from_sleep(last_tick_wall, now_wall, sleep_secs) {
                on_system_resume(&state).await;
            }
            last_tick_wall = now_wall;
            poll_once(&app_handle, &state, true, false).await;
        }
    });
}

/// Monotonic timers (tokio `Instant`) pause while macOS sleeps, Windows timers fire late: either
/// way a wall-clock gap far beyond the scheduled interval means the machine slept or hibernated.
fn resumed_from_sleep(last_wall_ms: i64, now_wall_ms: i64, interval_secs: u64) -> bool {
    let expected_ms = i64::try_from(interval_secs).unwrap_or(i64::MAX / 1000) * 1000;
    now_wall_ms - last_wall_ms > expected_ms + RESUME_GAP_SLACK_MS
}

/// After wake the Wi-Fi/uplink is usually re-associating: drop probe caches learned on the old
/// link, start a fresh RTT segment and give the network a moment so the first samples are real.
async fn on_system_resume(state: &CockpitState) {
    local_probe::reset_network_state();
    if let Some(id) = state.active_node_id.read().await.clone() {
        state.history.write().await.mark_rtt_epoch(&id, Utc::now().timestamp_millis());
        panel_tunnel::reset(&id).await;
    }
    tokio::time::sleep(RESUME_SETTLE).await;
}

fn carrier_interval(visible: bool) -> Duration {
    Duration::from_secs(if visible { 60 } else { 300 })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wall_clock_gap_beyond_interval_means_resume() {
        let t = 1_700_000_000_000;
        assert!(!resumed_from_sleep(t, t + 2_000, 2));
        assert!(!resumed_from_sleep(t, t + 15_000 + 29_000, 15)); // late timer, not sleep
        assert!(resumed_from_sleep(t, t + 15_000 + 31_000, 15));
        assert!(resumed_from_sleep(t, t + 3_600_000, 2)); // lid closed for an hour
    }
}
