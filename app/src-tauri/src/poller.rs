use crate::demo;
use crate::inbox;
use crate::jobs::{
    ip_care_due, poll_carriers_once, run_ip_care_once, spawn_auto_audit_if_needed,
    spawn_auto_ip_care_if_needed, spawn_auto_leak_check_if_needed,
};
use crate::local_probe;
use crate::metrics::{compute_health_score_with_streak, compute_smoothed_rtt, since_epoch};
use crate::mihomo;
use crate::models::{NodeState, TelemetryPoint, TelemetrySnapshot};
use crate::panel_tunnel;
use crate::stability::{self, StabilitySample};
use crate::state::{self, CockpitState};
use crate::storage;
use crate::tray;
use crate::xui;
use std::sync::Arc;
use std::time::{Duration, Instant};
use crate::desktop::ServiceEmitter;
use tauri::{AppHandle};
use tauri_plugin_notification::NotificationExt;

const RESUME_GAP_SLACK_MS: i64 = 30_000;
pub(crate) const RESUME_SETTLE: Duration = Duration::from_secs(4);
const TUNNEL_RESUME_GRACE_MS: i64 = 30_000;
const CARRIER_FRESH_MS: i64 = 60_000;

pub async fn set_demo_mode(app: &AppHandle, state: &CockpitState, demo: bool) {
    let changed = {
        let mut cfg = state.settings.write().await;
        if cfg.demo_mode == demo {
            None
        } else {
            cfg.demo_mode = demo;
            let gen = storage::SETTINGS_SAVE.bump();
            Some((gen, cfg.clone()))
        }
    };
    if let Some((gen, snapshot)) = changed {
        let _ = app.broadcast("cockpit://settings-updated", &snapshot);
        let _ = tokio::task::spawn_blocking(move || {
            storage::log::warn_on_err(
                "save_settings",
                storage::SETTINGS_SAVE.save_if_latest(gen, || storage::save_settings(&snapshot)),
            );
        })
        .await;
    }
}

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
    let _ = app.broadcast("cockpit://audit-updated", &cached_audit);

    let cached_ip_care = match node_id.as_deref() {
        Some(id) if !demo => state.ip_care_store.read().await.get(id).cloned(),
        _ => None,
    };
    {
        let mut latest = state.latest_ip_care.write().await;
        *latest = cached_ip_care.clone();
    }
    let _ = app.broadcast("cockpit://ip-care-updated", &cached_ip_care);
    {
        let mut leak_guard = state.latest_leak.write().await;
        let matches = !demo
            && node_id.is_some()
            && leak_guard.as_ref().and_then(|l| l.node_id.as_deref()) == node_id.as_deref();
        if !matches && leak_guard.is_some() {
            *leak_guard = None;
            *state.last_auto_leak_at.write().await = None;
            let _ = app.broadcast("cockpit://leak-updated", Option::<crate::models::LeakCheckResult>::None);
        }
    }
    let _ = app.broadcast("cockpit://active-node-updated", &node_id);
    drop(active);
    drop(nodes);
    drop(settings);

    panel_tunnel::set_active(if demo { None } else { node_id.as_deref() }).await;

    let carrier_stale = cached_carrier.as_ref().is_none_or(|c| {
        !crate::clock::is_fresh(crate::clock::now_ms(), c.updated_at, CARRIER_FRESH_MS)
    });
    if carrier_stale && (demo || active_meta) {
        let bg_app = app.clone();
        let bg_state = Arc::clone(state);
        tauri::async_runtime::spawn(async move {
            let _ = poll_carriers_once(&bg_app, &bg_state, false).await;
        });
    }
    if cached_audit.is_none() && node_id.is_some() && !demo && active_meta {
        spawn_auto_audit_if_needed(app.clone(), Arc::clone(state), node_id.clone(), 1);
    }
    if cached_ip_care.is_none() && node_id.is_some() && !demo {
        spawn_auto_ip_care_if_needed(app.clone(), Arc::clone(state), node_id, 2);
    }
    spawn_auto_leak_check_if_needed(app.clone(), Arc::clone(state), 1);
}

pub fn spawn_forced_poll(app: &AppHandle, state: &Arc<CockpitState>) {
    let bg_app = app.clone();
    let bg_state = Arc::clone(state);
    tauri::async_runtime::spawn(async move {
        poll_once(&bg_app, &bg_state, false, true).await;
    });
}

pub async fn recent_snapshot(state: &CockpitState, max_age_ms: i64) -> Option<TelemetrySnapshot> {
    let demo = state.settings.read().await.demo_mode;
    let active = state.active_node_id.read().await;
    let expected = active.as_deref().filter(|_| !demo).unwrap_or(demo::DEMO_NODE_ID);
    let latest = state.latest_snapshot.read().await;
    let snap = latest.as_ref()?;
    (snap.node_id == expected && crate::clock::is_fresh(crate::clock::now_ms(), snap.timestamp, max_age_ms))
        .then(|| snap.clone())
}

async fn process_inbox(app: &AppHandle, state: &Arc<CockpitState>, watch: &mut inbox::InboxWatch) -> bool {
    if !watch.changed().await {
        return false;
    }
    let _change = state.node_change_lock.lock().await;
    let inbox::InboxDrain { imported, rejected, .. } = inbox::drain_inbox_async(watch).await;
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

    for node in &imported {
        xui::evict_client(&node.id);
        local_probe::evict_node(&node.id, &node.host);
        panel_tunnel::forget(&node.id).await;
    }
    let fresh_nodes = tokio::task::spawn_blocking(storage::load_nodes)
        .await
        .unwrap_or_default();
    {
        let mut nodes_guard = state.nodes.write().await;
        *nodes_guard = fresh_nodes.clone();
    }
    crate::desktop::nodes_changed(&fresh_nodes);
    if let Some(node) = imported.last() {
        set_demo_mode(app, state, false).await;
        activate_node_state(app, state, Some(node.id.clone())).await;
        let _ = app.broadcast("cockpit://node-imported", node);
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
    state: &Arc<CockpitState>,
    skip_if_busy: bool,
    force_slow: bool,
) {
    if crate::platform::power::is_system_asleep() {
        return;
    }
    let _poll_guard = if skip_if_busy {
        match state.poll_lock.try_lock() {
            Ok(g) => g,
            Err(_) => return,
        }
    } else {
        state.poll_lock.lock().await
    };

    let (demo_mode, active_secs, idle_secs) = {
        let settings = state.settings.read().await;
        (settings.demo_mode, settings.poll_active_secs, settings.poll_idle_secs)
    };
    let active_node = {
        let nodes = state.nodes.read().await;
        let active_id = state.active_node_id.read().await;
        match active_id.as_deref() {
            Some(id) => nodes.iter().find(|n| n.id == id).cloned(),
            None => nodes.first().cloned(),
        }
    };

    let with_connections = state::any_window_visible(app);
    let epoch = state.engine.net_epoch();
    let snapshot = if demo_mode || active_node.is_none() {
        let real_shield = mihomo::probe_local_shield(force_slow, with_connections).await;
        let live = match active_node {
            None => crate::subscription::live::build_snapshot(state, &real_shield).await,
            Some(_) => None,
        };
        match live {
            Some(snapshot) => snapshot,
            None => demo::build_demo_snapshot(state, real_shield).await,
        }
    } else if let Some(node) = active_node {
        let secrets = storage::load_secrets(&node.id);
        let (probe_outcome, (xui_status, clients, xui_cached_backoff), mut shield) = tokio::join!(
            local_probe::probe_real_rtt_confirmed(&node),
            xui::fetch_xui_telemetry(&node, &secrets, force_slow),
            mihomo::probe_local_shield(force_slow, with_connections)
        );

        if let Some(leak) = state.latest_leak.read().await.clone() {
            if leak.node_id.as_deref() == Some(node.id.as_str()) {
                shield.apply_exit(&leak);
                shield.dns_leak = leak.dns_leak;
                shield.dns_summary = leak.dns_summary;
            }
        }

        let rtt_sample = probe_outcome.sample;
        let rtt_ms = rtt_sample.map(|s| s.ms);
        let rtt_method = rtt_sample.map(|s| s.method);
        let xui_monitored = xui::panel_is_monitored(&xui_status);
        let now_ms = crate::clock::now_ms();

        let local_offline = if rtt_ms.is_none() && !(xui_monitored && xui_status.connected) {
            crate::platform::uplink::local_uplink_reachable().await == Some(false)
        } else {
            false
        };

        let (xui_fail_streak, raw_node_state, reason_code, reason_summary) = if local_offline {
            (0, NodeState::Offline, None, None)
        } else {
            let streak = {
                let mut store = state.history.write().await;
                if let Some(method) = rtt_method {
                    let mut last = state.last_rtt_method.write().await;
                    if last.get(&node.id).is_some_and(|prev| *prev != method) {
                        store.mark_rtt_epoch(&node.id, now_ms);
                    }
                    last.insert(node.id.clone(), method);
                }
                if !xui_monitored || xui_status.connected {
                    store.record_xui_connectivity(&node.id, true)
                } else if xui_cached_backoff {
                    store.xui_fail_streak(&node.id)
                } else {
                    store.record_xui_connectivity(&node.id, false)
                }
            };
            let (mut st, mut code, mut summary) =
                stability::classify_sample(rtt_ms, probe_outcome.failure, &xui_status, streak);
            if st == NodeState::Degraded
                && matches!(code.as_deref(), Some("ssh_tunnel_paused" | "panel_disconnected"))
                && crate::platform::power::in_resume_grace(now_ms, TUNNEL_RESUME_GRACE_MS)
            {
                (st, code, summary) = (NodeState::Online, None, None);
            }
            (streak, st, code, summary)
        };

        let (effective_state, stability_event, stability_persist) = {
            let poll_secs = if with_connections { active_secs } else { idle_secs };
            let log_snippet = stability::build_log_snippet(
                now_ms,
                raw_node_state,
                reason_summary.as_deref(),
                xui_status.error.as_deref(),
            );
            let mut stab = state.stability.write().await;
            let outcome = stab.record_sample(
                &node.id,
                StabilitySample {
                    ts: now_ms,
                    poll_interval_secs: poll_secs,
                    state: raw_node_state,
                    rtt_ms,
                    rtt_method: rtt_method.map(|m| m.as_str().to_string()),
                    reason_code,
                    reason_summary: reason_summary.clone(),
                    log_snippet,
                    local_offline,
                },
            );
            if outcome.state_changed {
                let level = if outcome.effective_state == NodeState::Online { "info" } else { "warn" };
                let detail = reason_summary.as_deref().unwrap_or("已恢复在线");
                storage::log::record(level, &format!("node stability -> {}: {detail}", outcome.effective_state.as_str()));
            }
            let persist = stab
                .take_persist_snapshot(outcome.state_changed)
                .map(|map| (storage::STABILITY_SAVE.bump(), map));
            (outcome.effective_state, outcome.update_event, persist)
        };

        let (history_vec, display_rtt, jitter_ms, packet_loss_pct, health_score, health_status, persist_snap) =
            if local_offline {
                let store = state.history.read().await;
                let (hist, j, loss, score, status) = store.peek_snapshot_metrics(&node.id);
                (hist, None, j, loss, score, status, None)
            } else {
                let mut store = state.history.write().await;
                let (hist, j, loss) = store.record_real(
                    &node.id,
                    TelemetryPoint {
                        ts: now_ms,
                        rtt_ms,
                        rtt_method: rtt_method.map(|m| m.as_str().to_string()),
                        node_state: Some(effective_state),
                        vps_down_bps: if xui_status.connected { xui_status.net_down_bps } else { 0 },
                        vps_up_bps: if xui_status.connected { xui_status.net_up_bps } else { 0 },
                        xui_connected: xui_monitored.then_some(xui_status.connected),
                        local_down_bps: shield.local_down_bps,
                        local_up_bps: shield.local_up_bps,
                    },
                );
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
                    || (xui_fail_streak >= 2 && xui_monitored)
                    || (xui_status.connected && xui_status.xray_state != "running")
                    || shield.ipv6_leak == Some(true);
                let (score, status) = store.smooth_health_score(&node.id, raw_score, fast_react);
                let persist = store
                    .take_persist_snapshot(false)
                    .map(|buckets| (storage::HISTORY_SAVE.bump(), buckets));
                (hist, smoothed_rtt, j, loss, score, status, persist)
            };

        flush_telemetry_stores(app, persist_snap, stability_persist, stability_event);

        let subscription = crate::subscription::live::peek_live(state, &shield).await;

        TelemetrySnapshot {
            node_id: node.id.clone(),
            timestamp: now_ms,
            health_score,
            health_status,
            node_state: effective_state,
            rtt_ms: display_rtt,
            rtt_method: rtt_method.map(|m| m.as_str().to_string()),
            jitter_ms,
            packet_loss_pct,
            xui: xui_status,
            clients,
            local_shield: shield,
            history: history_vec,
            subscription,
        }
    } else {
        return;
    };

    let current_settings = state.settings.read().await.clone();
    let still_target = {
        let current_active = state.active_node_id.read().await;
        if snapshot.node_id == demo::DEMO_NODE_ID {
            current_settings.demo_mode || current_active.is_none()
        } else {
            !current_settings.demo_mode && current_active.as_deref() == Some(snapshot.node_id.as_str())
        }
    };
    if !still_target || state.engine.net_epoch() != epoch || crate::platform::power::is_system_asleep() {
        return;
    }

    tray::update_tray_title(app, &snapshot, &current_settings);

    let needs_auto_leak = snapshot.local_shield.mihomo_connected
        && !snapshot.local_shield.mode.eq_ignore_ascii_case("direct")
        && snapshot.local_shield.ipv6_leak.is_none();
    state.publish_snapshot(app, snapshot).await;
    if needs_auto_leak {
        spawn_auto_leak_check_if_needed(app.clone(), Arc::clone(state), 0);
    }
}

async fn run_due_ip_care(app: &AppHandle, state: &CockpitState) {
    let target_id = {
        let cfg = state.settings.read().await;
        if !cfg.ip_care_daily_check || cfg.demo_mode {
            return;
        }
        let active = state.active_node_id.read().await;
        let Some(id) = active.as_deref() else {
            return;
        };
        let store = state.ip_care_store.read().await;
        let now_ms = crate::clock::now_ms();
        ip_care_due(store.get(id), now_ms).then(|| id.to_string())
    };
    if let Some(id) = target_id {
        let _ = run_ip_care_once(app, state, Some(id), true).await;
    }
}

pub fn spawn_background_loops(app_handle: AppHandle, state: Arc<CockpitState>) {
    let inbox_app = app_handle.clone();
    let inbox_state = Arc::clone(&state);
    tauri::async_runtime::spawn(async move {
        let mut watch = inbox::InboxWatch::default();
        let mut interval = tokio::time::interval(Duration::from_secs(1));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            watch.wait_for_change().await;
            interval.tick().await;
            if process_inbox(&inbox_app, &inbox_state, &mut watch).await {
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
                tray_state.poll_wake.notify_one();
                continue;
            };
            state::emit_to_visible_windows(&tray_app, "cockpit://live-traffic", &s.to_event());
            let rtt_opt = {
                let latest = tray_state.latest_snapshot.read().await;
                let Some(snap) = latest.as_ref() else {
                    continue;
                };
                tray::local_delay(snap)
            };
            if cfg!(windows) {
                continue;
            }
            let mode = tray_state.settings.read().await.tray_display.clone();
            if mode == "dot-only" || mode == "rtt-only" {
                continue;
            }
            tray::update_tray_title_values(&tray_app, Some(s.down_bps), rtt_opt, &mode);
        }
    });

    let sub_app = app_handle.clone();
    let sub_state = Arc::clone(&state);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(90)).await;
        let mut interval = tokio::time::interval(Duration::from_secs(15 * 60));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            interval.tick().await;
            crate::subscription::commands::refresh_due_subscriptions(&sub_app, &sub_state).await;
        }
    });

    let carrier_app = app_handle.clone();
    let carrier_state = Arc::clone(&state);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(2)).await;
        let mut last_run: Option<Instant> = None;
        loop {
            if crate::platform::power::is_system_asleep() {
                tokio::time::sleep(Duration::from_secs(10)).await;
                continue;
            }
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

    spawn_auto_audit_if_needed(app_handle.clone(), Arc::clone(&state), None, 3);
    spawn_auto_leak_check_if_needed(app_handle.clone(), Arc::clone(&state), 2);

    let care_app = app_handle.clone();
    let care_state = Arc::clone(&state);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(6)).await;
        loop {
            run_due_ip_care(&care_app, &care_state).await;
            tokio::time::sleep(Duration::from_secs(3600)).await;
        }
    });

    crate::updater::spawn_periodic_check(app_handle.clone(), Arc::clone(&state));
    stability::standby::spawn(app_handle.clone(), Arc::clone(&state));

    tauri::async_runtime::spawn(async move {
        poll_once(&app_handle, &state, false, true).await;
        let mut lan = crate::commands::lan_address().await.ok().flatten();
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
            let last_tick_wall = crate::clock::now_ms();
            // 定时采样可以跳过，切换模式等主动刷新必须等在途采样结束。
            let skip_if_busy = tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(sleep_secs)) => true,
                _ = state.poll_wake.notified() => false,
            };
            let now_wall = crate::clock::now_ms();
            if crate::platform::power::is_system_asleep() {
                continue;
            }
            let address = crate::commands::lan_address().await.ok().flatten();
            let changed = crate::platform::uplink::lan_changed(&mut lan, address);
            if let Some((sleep_start, wake_ms)) = crate::platform::power::take_pending_resume() {
                on_system_resume(&app_handle, &state, sleep_start, wake_ms).await;
            } else if resumed_from_sleep(last_tick_wall, now_wall, sleep_secs) {
                crate::platform::power::record_resume(now_wall);
                on_system_resume(&app_handle, &state, last_tick_wall, now_wall).await;
            } else if changed {
                invalidate_network(&app_handle, &state).await;
                spawn_auto_leak_check_if_needed(app_handle.clone(), Arc::clone(&state), 1);
            }
            poll_once(&app_handle, &state, skip_if_busy, false).await;
        }
    });
}

pub(crate) fn resumed_from_sleep(last_wall_ms: i64, now_wall_ms: i64, interval_secs: u64) -> bool {
    let expected_ms = i64::try_from(interval_secs).unwrap_or(i64::MAX / 1000) * 1000;
    now_wall_ms - last_wall_ms > expected_ms + RESUME_GAP_SLACK_MS
}

async fn invalidate_network(app: &AppHandle, state: &Arc<CockpitState>) {
    state.engine.bump_net_epoch();
    let now = crate::clock::now_ms();
    mihomo::proxies::network_changed(now);
    state.history.write().await.mark_rtt_epoch(crate::subscription::live::HISTORY_KEY, now);
    let _ = app.broadcast("engine://network-changed", ());
    crate::mihomo::trace::invalidate_exit_cache();
    local_probe::reset_network_state();
    mihomo::reconnect_traffic_stream();
    crate::subscription::live::invalidate_delay_cache();
    *state.latest_exit_profile.write().await = None;
    // 隐藏窗口也要清掉旧出口，重新显示时由前端按需探测。
    let _ = app.broadcast("cockpit://exit-profile-updated", Option::<crate::exit_profile::ExitProfileSnapshot>::None);
    *state.latest_leak.write().await = None;
    let _ = app.broadcast("cockpit://leak-updated", Option::<crate::models::LeakCheckResult>::None);
    *state.last_auto_leak_at.write().await = None;
    state.engine.wake.notify_one();
}

async fn on_system_resume(app: &AppHandle, state: &Arc<CockpitState>, sleep_start_ms: i64, wake_ms: i64) {
    invalidate_network(app, state).await;
    state.stability.write().await.on_system_resume(sleep_start_ms, wake_ms);
    if let Some(id) = state.active_node_id.read().await.clone() {
        let mut hist = state.history.write().await;
        hist.mark_rtt_epoch(&id, wake_ms);
        hist.reset_xui_streak(&id);
        drop(hist);
        panel_tunnel::reset(&id).await;
    }
    let cleanup = async {
        let Ok(_op) = state.engine.op_lock.try_lock() else { return };
        let engine = state.engine.snapshot().await;
        if engine.phase == crate::engine::models::EnginePhase::Running && engine.mode != "direct" {
            mihomo::reset_before_sleep(sleep_start_ms).await;
        }
    };
    tokio::join!(tokio::time::sleep(RESUME_SETTLE), cleanup);
    spawn_auto_leak_check_if_needed(app.clone(), Arc::clone(state), 1);
}

pub(crate) fn flush_telemetry_stores(
    app: &AppHandle,
    history_persist: Option<(u64, std::collections::HashMap<String, std::collections::VecDeque<crate::models::HistoryBucket>>)>,
    stability_persist: Option<(u64, crate::models::PersistedStabilityMap)>,
    stability_event: Option<crate::models::StabilityUpdateEvent>,
) {
    if let Some((gen, buckets)) = history_persist {
        tokio::task::spawn_blocking(move || {
            storage::log::warn_on_err(
                "save_history_buckets",
                storage::HISTORY_SAVE.save_if_latest(gen, || storage::save_history_buckets(&buckets)),
            );
        });
    }
    if let Some((gen, map)) = stability_persist {
        tokio::task::spawn_blocking(move || {
            storage::log::warn_on_err(
                "save_stability_store",
                storage::STABILITY_SAVE.save_if_latest(gen, || storage::save_stability_store(&map)),
            );
        });
    }
    if let Some(ev) = stability_event {
        state::emit_to_visible_windows(app, "cockpit://stability-updated", &ev);
    }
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
        assert!(!resumed_from_sleep(t, t + 15_000 + 29_000, 15));
        assert!(resumed_from_sleep(t, t + 15_000 + 31_000, 15));
        assert!(resumed_from_sleep(t, t + 3_600_000, 2));
    }
}
