use crate::carrier_probe;
use crate::demo;
use crate::inbox;
use crate::ip_care;
use crate::local_probe;
use crate::metrics::{compute_health_score_with_streak, compute_smoothed_rtt};
use crate::mihomo;
use crate::models::{
    AuditReport, AuditStatusEvent, CarrierQualitySnapshot, IpCareNodeState, IpCareStatusEvent,
    TelemetryPoint, TelemetrySnapshot,
};
use crate::panel_tunnel;
use crate::ssh_audit;
use crate::state::{self, CockpitState};
use crate::storage;
use crate::tray;
use crate::xui;
use chrono::Utc;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;

/// A cached carrier snapshot younger than this is shown as-is on node activation.
const CARRIER_FRESH_MS: i64 = 60_000;
const IP_CARE_HISTORY_MAX: usize = 30;
const IP_CARE_DAILY_INTERVAL_MS: i64 = 24 * 60 * 60 * 1000;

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

    let carrier_stale = cached_carrier.as_ref().is_none_or(|c| {
        Utc::now().timestamp_millis() - c.updated_at > CARRIER_FRESH_MS
    });
    if carrier_stale {
        let bg_app = app.clone();
        let bg_state = Arc::clone(state);
        tauri::async_runtime::spawn(async move {
            // Waits for an in-flight probe of the previous node instead of skipping, so the new
            // node gets real data right after it instead of up to 60s / 300s later.
            let _ = poll_carriers_once(&bg_app, &bg_state, false).await;
        });
    }
    if cached_audit.is_none() && node_id.is_some() && !demo {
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
        let (rtt_ms, (xui_status, clients), mut shield) = tokio::join!(
            local_probe::probe_real_rtt(&node),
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

        let now_ms = Utc::now().timestamp_millis();
        let (history_vec, jitter_ms, packet_loss_pct, health_score, health_status, persist_snap) = {
            let mut store = state.history.write().await;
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
            let smoothed_rtt = compute_smoothed_rtt(&hist, rtt_ms);
            let (raw_score, _) = compute_health_score_with_streak(
                smoothed_rtt,
                loss,
                &xui_status,
                &shield,
                xui_fail_streak,
            );
            let fast_react = smoothed_rtt.is_none()
                || xui_fail_streak >= 2
                || (xui_status.connected && xui_status.xray_state != "running")
                || shield.ipv6_leak == Some(true);
            let (score, status) = store.smooth_health_score(&node.id, raw_score, fast_react);
            let persist = store.take_persist_snapshot(false);
            (hist, j, loss, score, status, persist)
        };

        if let Some(buckets) = persist_snap {
            tokio::task::spawn_blocking(move || {
                let _ = storage::save_history_buckets(&buckets);
            });
        }

        TelemetrySnapshot {
            node_id: node.id.clone(),
            timestamp: now_ms,
            health_score,
            health_status,
            rtt_ms,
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

pub async fn poll_carriers_once(
    app: &AppHandle,
    state: &CockpitState,
    skip_if_busy: bool,
) -> Option<CarrierQualitySnapshot> {
    let _guard = if skip_if_busy {
        match state.carrier_lock.try_lock() {
            Ok(g) => g,
            Err(_) => return state.latest_carrier_quality.read().await.clone(),
        }
    } else {
        state.carrier_lock.lock().await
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

    let snapshot = if settings.demo_mode || active_node.is_none() {
        let tick = *state.demo_tick.read().await;
        carrier_probe::build_demo_carrier_quality(tick)
    } else {
        let node = active_node?;
        let probed = carrier_probe::probe_node_carriers(&node).await;
        let now_ms = Utc::now().timestamp_millis();
        match probed {
            Ok(readings) => {
                let (snap, persist_map) = {
                    let mut store = state.carrier_history.write().await;
                    let snap = store.record_batch(&node.id, now_ms, &readings);
                    let persist = store.take_persist_snapshot();
                    (snap, persist)
                };
                if let Some(map) = persist_map {
                    tokio::task::spawn_blocking(move || {
                        let _ = storage::save_carrier_history(&map);
                    });
                }
                snap
            }
            Err(err) => {
                let store = state.carrier_history.read().await;
                store.build_snapshot(&node.id, now_ms, Some(err))
            }
        }
    };

    // The user may have switched nodes during the (up to 10s) SSH probe: the history above is
    // still recorded for the probed node, but never publish it under the new node's header.
    let still_target = {
        let demo_now = state.settings.read().await.demo_mode;
        let active = state.active_node_id.read().await;
        if snapshot.node_id == demo::DEMO_NODE_ID {
            demo_now || active.is_none()
        } else {
            !demo_now && active.as_deref().is_none_or(|id| id == snapshot.node_id)
        }
    };
    if !still_target {
        return state.latest_carrier_quality.read().await.clone();
    }
    {
        let mut latest = state.latest_carrier_quality.write().await;
        *latest = Some(snapshot.clone());
    }
    state::emit_to_visible_windows(app, "cockpit://carrier-quality-updated", &snapshot);
    Some(snapshot)
}

pub async fn run_audit_once(
    app: &AppHandle,
    state: &CockpitState,
    node_id: Option<String>,
    is_auto: bool,
) -> Result<Option<AuditReport>, String> {
    let _guard = state.audit_lock.lock().await;
    let settings = state.settings.read().await.clone();
    let target = {
        let nodes = state.nodes.read().await;
        let active_id = state.active_node_id.read().await;
        let id = node_id.or_else(|| active_id.clone());
        id.and_then(|i| nodes.iter().find(|n| n.id == i).cloned())
    };

    if settings.demo_mode || target.is_none() {
        if is_auto && state.latest_audit.read().await.is_some() {
            return Ok(state.latest_audit.read().await.clone());
        }
        let report = demo::build_demo_audit_report();
        {
            let mut cache = state.latest_audit.write().await;
            *cache = Some(report.clone());
        }
        let _ = app.emit("cockpit://audit-updated", Some(&report));
        return Ok(Some(report));
    }

    let node = target.ok_or_else(|| "未找到目标节点".to_string())?;

    if is_auto {
        let cached = state.audit_reports.read().await.get(&node.id).cloned();
        if let Some(existing) = cached {
            if existing.error.is_none() && !existing.items.is_empty() {
                let still_active = state
                    .active_node_id
                    .read()
                    .await
                    .as_deref()
                    .is_none_or(|id| id == node.id);
                if still_active {
                    let mut cache = state.latest_audit.write().await;
                    if cache.as_ref().map(|r| r.node_id.as_str()) != Some(node.id.as_str()) {
                        *cache = Some(existing.clone());
                        let _ = app.emit("cockpit://audit-updated", Some(&existing));
                    }
                }
                return Ok(Some(existing));
            }
        }
        let first_attempt = state
            .auto_audited_nodes
            .lock()
            .await
            .insert(node.id.clone());
        if !first_attempt {
            return Ok(None);
        }
    }

    let _ = app.emit(
        "cockpit://audit-status",
        &AuditStatusEvent {
            running: true,
            auto_triggered: is_auto,
            node_id: Some(node.id.clone()),
        },
    );

    let report = ssh_audit::run_ssh_audit(&node).await;

    let _ = app.emit(
        "cockpit://audit-status",
        &AuditStatusEvent {
            running: false,
            auto_triggered: is_auto,
            node_id: Some(node.id.clone()),
        },
    );

    if report.error.is_none() && !report.items.is_empty() {
        let persist_map = {
            let mut map = state.audit_reports.write().await;
            map.insert(node.id.clone(), report.clone());
            map.clone()
        };
        tokio::task::spawn_blocking(move || {
            let _ = storage::save_audit_reports(&persist_map);
        });
    }

    let still_active = state
        .active_node_id
        .read()
        .await
        .as_deref()
        .is_none_or(|id| id == node.id);
    if still_active {
        let should_surface = !is_auto
            || report.error.is_none()
            || state.latest_audit.read().await.is_none();
        if should_surface {
            let mut cache = state.latest_audit.write().await;
            *cache = Some(report.clone());
            let _ = app.emit("cockpit://audit-updated", Some(&report));
        }
    }

    Ok(Some(report))
}

pub fn spawn_auto_audit_if_needed(
    app: AppHandle,
    state: Arc<CockpitState>,
    node_id: Option<String>,
    delay_secs: u64,
) {
    tauri::async_runtime::spawn(async move {
        if delay_secs > 0 {
            tokio::time::sleep(Duration::from_secs(delay_secs)).await;
        }
        let _ = run_audit_once(&app, &state, node_id, true).await;
    });
}

pub async fn run_ip_care_once(
    app: &AppHandle,
    state: &CockpitState,
    node_id: Option<String>,
    is_auto: bool,
) -> Result<Option<IpCareNodeState>, String> {
    let _guard = state.ip_care_lock.lock().await;
    let settings = state.settings.read().await;
    if settings.demo_mode {
        if is_auto {
            return Ok(None);
        }
        let demo_state = demo::build_demo_ip_care_state();
        *state.latest_ip_care.write().await = Some(demo_state.clone());
        let _ = app.emit("cockpit://ip-care-updated", Some(&demo_state));
        return Ok(Some(demo_state));
    }
    drop(settings);
    let target = {
        let nodes = state.nodes.read().await;
        let active_id = state.active_node_id.read().await;
        if is_auto && node_id.is_some() && node_id != *active_id {
            return Ok(None);
        }
        let id = node_id.or_else(|| active_id.clone());
        id.and_then(|i| nodes.iter().find(|n| n.id == i).cloned())
    };

    let node = target.ok_or_else(|| "未找到目标节点".to_string())?;
    let existing = state.ip_care_store.read().await.get(&node.id).cloned();

    if is_auto && !ip_care_due(existing.as_ref(), Utc::now().timestamp_millis()) {
        return Ok(existing);
    }

    let keys = tokio::task::spawn_blocking(storage::load_intel_keys)
        .await.map_err(|e| e.to_string())?;
    let _ = app.emit(
        "cockpit://ip-care-status",
        &IpCareStatusEvent {
            running: true,
            auto_triggered: is_auto,
            node_id: Some(node.id.clone()),
        },
    );

    let prev_point = existing.as_ref().and_then(|s| s.history.last());

    let report = ip_care::run_ip_care_check(&node, &keys, prev_point).await;

    let _ = app.emit(
        "cockpit://ip-care-status",
        &IpCareStatusEvent {
            running: false,
            auto_triggered: is_auto,
            node_id: Some(node.id.clone()),
        },
    );

    let updated_node_state = {
        let nodes = state.nodes.read().await;
        if !nodes.iter().any(|n| n.id == node.id) {
            return Ok(None);
        }
        let mut store = state.ip_care_store.write().await;
        let mut snapshot = store.clone();
        let entry = snapshot.entry(node.id.clone()).or_default();
        if report.error.is_none() {
            entry.history.push(ip_care::to_history_point(&report));
            if entry.history.len() > IP_CARE_HISTORY_MAX {
                let excess = entry.history.len() - IP_CARE_HISTORY_MAX;
                entry.history.drain(0..excess);
            }
        }
        entry.latest = Some(report.clone());
        let cloned_entry = entry.clone();
        tokio::task::spawn_blocking(move || storage::save_ip_care_store(&snapshot))
            .await.map_err(|e| e.to_string())??;
        store.insert(node.id.clone(), cloned_entry.clone());
        cloned_entry
    };
    let settings = state.settings.read().await;
    if settings.demo_mode {
        return Ok(Some(updated_node_state));
    }
    let Some(_target) = state::active_ip_care_target(&state.active_node_id, &node.id).await else {
        return Ok(Some(updated_node_state));
    };
    *state.latest_ip_care.write().await = Some(updated_node_state.clone());
    let _ = app.emit("cockpit://ip-care-updated", Some(&updated_node_state));

    let has_critical = report.google_radar.status == "cn_locked" || report.dnsbl_listed > 0;
    let should_notify = if is_auto {
        !report.drift_alerts.is_empty()
    } else {
        !report.drift_alerts.is_empty() || has_critical
    };
    if should_notify {
        let body = if !report.drift_alerts.is_empty() {
            format!("{}：{}", node.name, report.drift_alerts.join("；"))
        } else if report.google_radar.status == "cn_locked" {
            format!("{} 检测到 Google 送中 (CN)，请及时处置", node.name)
        } else {
            format!("{} 命中 {} 项 DNSBL 黑名单", node.name, report.dnsbl_listed)
        };
        let _ = app
            .notification()
            .builder()
            .title("Clearpath IP 养护预警")
            .body(body)
            .show();
    }

    Ok(Some(updated_node_state))
}

pub fn spawn_auto_ip_care_if_needed(
    app: AppHandle,
    state: Arc<CockpitState>,
    node_id: Option<String>,
    delay_secs: u64,
) {
    tauri::async_runtime::spawn(async move {
        if delay_secs > 0 {
            tokio::time::sleep(Duration::from_secs(delay_secs)).await;
        }
        let _ = run_ip_care_once(&app, &state, node_id, true).await;
    });
}

fn ip_care_due(state: Option<&IpCareNodeState>, now: i64) -> bool {
    state.and_then(|s| s.latest.as_ref()).is_none_or(|r| {
        now.saturating_sub(r.checked_at_ms) >= IP_CARE_DAILY_INTERVAL_MS
    })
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
            if let Some(s) = sample {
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
        }
    });

    // 3. Low-frequency zero-agent 3-carrier quality probe (60s visible / 300s hidden)
    let carrier_app = app_handle.clone();
    let carrier_state = Arc::clone(&state);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(2)).await;
        loop {
            poll_carriers_once(&carrier_app, &carrier_state, true).await;
            let sleep_secs = if state::any_window_visible(&carrier_app) {
                60
            } else {
                300
            };
            tokio::time::sleep(Duration::from_secs(sleep_secs)).await;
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
            poll_once(&app_handle, &state, true, false).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn daily_patrol_does_not_repeat_failed_first_check() {
        let checked = IpCareNodeState {
            latest: Some(crate::models::IpCareReport {
                checked_at_ms: 1000,
                error: Some("DNS unavailable".into()),
                ..Default::default()
            }),
            ..Default::default()
        };
        assert!(ip_care_due(None, 1000));
        assert!(!ip_care_due(Some(&checked), 6000));
        assert!(ip_care_due(Some(&checked), 1000 + IP_CARE_DAILY_INTERVAL_MS));
    }
}
