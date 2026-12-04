use crate::demo;
use crate::local_probe;
use crate::models::{
    AiProbeResult, AppSettings, AppSettingsPatch, AuditReport, CachedDiagnostics,
    CarrierQualitySnapshot, GitHubReleaseInfo, HandoffPayload, HistoryBucket, IpCareNodeState,
    IpIntelKeysPatch, IpIntelKeysStatus, LeakCheckResult, LocalWifiReport, NodeConfig,
    TelemetrySnapshot, WifiQuickFixResult,
};
use crate::panel_tunnel;
use crate::jobs;
use crate::poller;
use crate::state::{self, CockpitState};
use crate::storage;
use crate::tray;
use crate::updater;
use crate::wifi;
use tauri_plugin_autostart::ManagerExt;

use crate::xui;
use chrono::Utc;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, EventTarget, State};

/// Allowed main window navigation tabs (mirrors `CockpitApp.tsx`).
const NAV_TABS: [&str; 8] = [
    "overview", "network", "ipcare", "wifi", "users", "audit", "shield", "settings",
];
/// `trigger_refresh` reuses a snapshot this young instead of issuing another forced slow poll.
const REFRESH_COALESCE_MS: i64 = 1500;

/// Last redacted log lines for the AI diagnostic package (file read stays off the async runtime).
#[tauri::command]
pub async fn get_recent_logs(limit: Option<usize>) -> Result<Vec<String>, String> {
    let n = limit.unwrap_or(40).min(200);
    tokio::task::spawn_blocking(move || storage::log::recent(n)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_nodes(state: State<'_, Arc<CockpitState>>) -> Result<Vec<NodeConfig>, String> {
    Ok(state.nodes.read().await.clone())
}

#[tauri::command]
pub async fn get_active_node_id(
    state: State<'_, Arc<CockpitState>>,
) -> Result<Option<String>, String> {
    Ok(state.active_node_id.read().await.clone())
}

#[tauri::command]
pub async fn set_active_node(
    node_id: String,
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<(), String> {
    let _change = state.node_change_lock.lock().await;
    if !state.nodes.read().await.iter().any(|n| n.id == node_id) {
        return Err("未找到目标节点".to_string());
    }
    let state = Arc::clone(&state);
    let previous = state.active_node_id.read().await.clone();
    poller::set_demo_mode(&app, &state, false).await;
    poller::activate_node_state(&app, &state, Some(node_id.clone())).await;
    if let Some(prev) = previous.filter(|prev| *prev != node_id) {
        // Non-active nodes must not keep a resident `ssh -L` child.
        panel_tunnel::release(&prev).await;
    }
    poller::spawn_forced_poll(&app, &state);
    Ok(())
}

#[tauri::command]
pub async fn upsert_node(
    payload: HandoffPayload,
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<NodeConfig, String> {
    let _change = state.node_change_lock.lock().await;
    let (node, nodes) = tokio::task::spawn_blocking(move || storage::upsert_from_handoff(payload))
        .await
        .map_err(|e| format!("保存节点失败: {e}"))??;
    // Credentials / SSH host/user/key may have changed: reset 3x-ui sessions and the tunnel.
    xui::evict_client(&node.id);
    panel_tunnel::forget(&node.id).await;
    let state = Arc::clone(&state);
    let previous = state.active_node_id.read().await.clone();
    {
        let mut guard = state.nodes.write().await;
        *guard = nodes.clone();
    }
    let _ = app.emit("cockpit://nodes-updated", &nodes);
    poller::set_demo_mode(&app, &state, false).await;
    poller::activate_node_state(&app, &state, Some(node.id.clone())).await;
    if let Some(prev) = previous.filter(|prev| *prev != node.id) {
        panel_tunnel::release(&prev).await;
    }
    poller::spawn_forced_poll(&app, &state);
    Ok(node)
}

#[tauri::command]
pub async fn delete_node(
    node_id: String,
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<Vec<NodeConfig>, String> {
    let _change = state.node_change_lock.lock().await;
    let id = node_id.clone();
    let nodes = tokio::task::spawn_blocking(move || storage::remove_node(&id))
        .await
        .map_err(|e| format!("移除节点失败: {e}"))??;
    xui::evict_client(&node_id);
    panel_tunnel::forget(&node_id).await;
    {
        let mut hist = state.history.write().await;
        hist.remove_node(&node_id);
        if let Some(buckets) = hist.take_persist_snapshot(true) {
            tokio::task::spawn_blocking(move || {
                storage::log::warn_on_err("save_history_buckets", storage::save_history_buckets(&buckets));
            });
        }
    }
    {
        let mut carrier_hist = state.carrier_history.write().await;
        carrier_hist.remove_node(&node_id);
        if let Some(map) = carrier_hist.take_persist_snapshot() {
            tokio::task::spawn_blocking(move || {
                storage::log::warn_on_err("save_carrier_history", storage::save_carrier_history(&map));
            });
        }
    }
    {
        let mut audit_map = state.audit_reports.write().await;
        if audit_map.remove(&node_id).is_some() {
            let persist = audit_map.clone();
            tokio::task::spawn_blocking(move || {
                storage::log::warn_on_err("save_audit_reports", storage::save_audit_reports(&persist));
            });
        }
    }
    state.auto_audited_nodes.lock().await.remove(&node_id);
    {
        let mut guard = state.nodes.write().await;
        *guard = nodes.clone();
    }
    // A finishing probe holds nodes.read() through its store commit. After the
    // removal above no late probe can recreate the deleted entry on disk.
    let cleanup = {
        let mut store = state.ip_care_store.write().await;
        store.remove(&node_id);
        let snapshot = store.clone();
        tokio::task::spawn_blocking(move || storage::save_ip_care_store(&snapshot)).await
    };
    let _ = app.emit("cockpit://nodes-updated", &nodes);
    let state = Arc::clone(&state);
    let current = state.active_node_id.read().await.clone();
    if nodes.is_empty() {
        poller::set_demo_mode(&app, &state, true).await;
    }
    if nodes.is_empty() || current.as_deref() == Some(node_id.as_str()) {
        let next_active = nodes.first().map(|n| &n.id).cloned();
        poller::activate_node_state(&app, &state, next_active).await;
    }
    poller::spawn_forced_poll(&app, &state);
    cleanup.map_err(|e| e.to_string())??;
    Ok(nodes)
}

#[tauri::command]
pub async fn reorder_nodes(
    node_ids: Vec<String>,
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<Vec<NodeConfig>, String> {
    let _change = state.node_change_lock.lock().await;
    let nodes = tokio::task::spawn_blocking(move || storage::reorder_nodes(&node_ids))
        .await
        .map_err(|e| format!("调整节点顺序失败: {e}"))??;
    {
        let mut guard = state.nodes.write().await;
        *guard = nodes.clone();
    }
    let _ = app.emit("cockpit://nodes-updated", &nodes);
    Ok(nodes)
}

#[tauri::command]
pub async fn get_latest_telemetry(
    state: State<'_, Arc<CockpitState>>,
) -> Result<Option<TelemetrySnapshot>, String> {
    Ok(state.latest_snapshot.read().await.clone())
}

#[tauri::command]
pub async fn get_cached_diagnostics(
    state: State<'_, Arc<CockpitState>>,
) -> Result<CachedDiagnostics, String> {
    Ok(state.get_cached_diagnostics().await)
}

#[tauri::command]
pub async fn get_history_24h(
    node_id: Option<String>,
    state: State<'_, Arc<CockpitState>>,
) -> Result<Vec<HistoryBucket>, String> {
    let demo_mode = state.settings.read().await.demo_mode;
    let target_id = match node_id {
        Some(id) if !id.is_empty() => Some(id),
        _ => state.active_node_id.read().await.clone(),
    };
    if demo_mode || target_id.is_none() || target_id.as_deref() == Some(demo::DEMO_NODE_ID) {
        return Ok(demo::build_demo_history_24h());
    }
    let id = target_id.unwrap_or_default();
    let store = state.history.read().await;
    Ok(store.get_24h_buckets(&id, Utc::now().timestamp_millis()))
}

#[tauri::command]
pub async fn trigger_refresh(
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<Option<TelemetrySnapshot>, String> {
    if let Some(snap) = poller::recent_snapshot(&state, REFRESH_COALESCE_MS).await {
        return Ok(Some(snap));
    }
    if state.poll_lock.try_lock().is_err() {
        // A poll is already in flight (e.g. the startup tick): wait for it and reuse its result
        // instead of queueing a second back-to-back slow poll.
        drop(state.poll_lock.lock().await);
        if let Some(snap) = poller::recent_snapshot(&state, REFRESH_COALESCE_MS).await {
            return Ok(Some(snap));
        }
    }
    poller::poll_once(&app, &state, false, true).await;
    Ok(state.latest_snapshot.read().await.clone())
}

#[tauri::command]
pub async fn probe_ai_endpoints_cmd(
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<Vec<AiProbeResult>, String> {
    let results = local_probe::probe_ai_endpoints().await;
    {
        let mut cache = state.latest_ai_probes.write().await;
        *cache = results.clone();
    }
    let _ = app.emit("cockpit://ai-probes-updated", &results);
    Ok(results)
}

#[tauri::command]
pub async fn run_leak_check_cmd(
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<LeakCheckResult, String> {
    let host = {
        let nodes = state.nodes.read().await;
        let active_id = state.active_node_id.read().await;
        active_id
            .as_deref()
            .and_then(|id| nodes.iter().find(|n| n.id == id))
            .map(|n| &n.host)
            .cloned()
    };
    let result = local_probe::run_leak_check(host.as_deref()).await;
    {
        let mut cache = state.latest_leak.write().await;
        *cache = Some(result.clone());
    }
    let _ = app.emit("cockpit://leak-updated", &result);
    Ok(result)
}

#[tauri::command]
pub async fn run_ssh_audit_cmd(
    node_id: Option<String>,
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<AuditReport, String> {
    jobs::run_audit_once(&app, &state, node_id, false)
        .await?
        .ok_or_else(|| "未找到目标节点".to_string())
}

#[tauri::command]
pub async fn run_ip_care_cmd(
    node_id: Option<String>,
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<IpCareNodeState, String> {
    jobs::run_ip_care_once(&app, &state, node_id, false)
        .await?
        .ok_or_else(|| "未找到目标节点".to_string())
}

#[tauri::command]
pub async fn get_intel_keys_status() -> Result<IpIntelKeysStatus, String> {
    tokio::task::spawn_blocking(storage::get_intel_keys_status)
        .await
        .map_err(|e| format!("读取情报 Key 状态失败: {e}"))
}

#[tauri::command]
pub async fn save_intel_keys(patch: IpIntelKeysPatch) -> Result<IpIntelKeysStatus, String> {
    tokio::task::spawn_blocking(move || storage::update_intel_keys(patch))
        .await
        .map_err(|e| format!("保存情报 Key 失败: {e}"))?
}

#[tauri::command]
pub async fn probe_carrier_quality_cmd(
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<Option<CarrierQualitySnapshot>, String> {
    Ok(jobs::poll_carriers_once(&app, &state, false).await)
}

#[tauri::command]
pub async fn run_local_wifi_diag_cmd(
    include_speed_test: bool,
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<LocalWifiReport, String> {
    let _guard = state.wifi_diag_lock.lock().await;
    let (vps_rtt_ms, tun_hint) = {
        let snap = state.latest_snapshot.read().await;
        match snap.as_ref() {
            Some(s) => (s.rtt_ms, s.local_shield.tun_enabled.unwrap_or(false)),
            None => (None, false),
        }
    };
    let progress_app = app.clone();
    let report = wifi::run_serial_wifi_diag(include_speed_test, vps_rtt_ms, tun_hint, move |p| {
        state::emit_to_visible_windows(&progress_app, "cockpit://wifi-diag-progress", &p);
    })
    .await;
    {
        let mut cache = state.latest_wifi_report.write().await;
        *cache = Some(report.clone());
    }
    let _ = app.emit("cockpit://wifi-diag-updated", &report);
    Ok(report)
}

#[tauri::command]
pub async fn run_wifi_safe_fix_cmd(
    action: String,
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<WifiQuickFixResult, String> {
    let _guard = state.wifi_diag_lock.lock().await;
    let tun_hint = {
        let snap = state.latest_snapshot.read().await;
        snap.as_ref()
            .and_then(|s| s.local_shield.tun_enabled)
            .unwrap_or(false)
    };
    let progress_app = app.clone();
    wifi::run_safe_fix(&action, tun_hint, move |p| {
        state::emit_to_visible_windows(&progress_app, "cockpit://wifi-diag-progress", &p);
    })
    .await
}

#[tauri::command]
pub fn get_platform_info() -> crate::models::PlatformInfo {
    crate::platform::platform_info()
}

#[tauri::command]
pub async fn get_settings(
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<AppSettings, String> {
    let os_enabled = tokio::task::spawn_blocking(move || app.autolaunch().is_enabled())
        .await
        .ok()
        .and_then(Result::ok);
    if let Some(enabled) = os_enabled {
        let mut settings = state.settings.write().await;
        settings.launch_at_login = enabled;
        return Ok(settings.clone());
    }
    Ok(state.settings.read().await.clone())
}

#[tauri::command]
pub async fn update_settings(
    patch: AppSettingsPatch,
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<AppSettings, String> {
    let _change = state.node_change_lock.lock().await;
    if let Some(enabled) = patch.launch_at_login {
        let handle = app.clone();
        tokio::task::spawn_blocking(move || {
            if enabled {
                handle.autolaunch().enable()
            } else {
                handle.autolaunch().disable()
            }
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("系统拒绝更改登录启动设置: {e}"))?;
    }
    let (prev_demo, updated) = {
        let mut guard = state.settings.write().await;
        let prev_demo = guard.demo_mode;
        patch.apply_to(&mut guard);
        guard.inbox_dir = storage::inbox_dir().to_string_lossy().to_string();
        if patch.theme.is_some() {
            crate::platform::window::sync_window_theme(&app, &guard.theme);
        }
        (prev_demo, guard.clone())
    };
    let to_save = updated.clone();
    tokio::task::spawn_blocking(move || storage::save_settings(&to_save))
        .await
        .map_err(|e| format!("保存设置失败: {e}"))??;
    let _ = app.emit("cockpit://settings-updated", &updated);
    if prev_demo != updated.demo_mode {
        let state = Arc::clone(&state);
        let active_id = state.active_node_id.read().await.clone();
        poller::activate_node_state(&app, &state, active_id).await;
        if updated.demo_mode {
            jobs::spawn_auto_audit_if_needed(app.clone(), Arc::clone(&state), None, 1);
        }
    }
    // One wake of the adaptive loop refreshes telemetry and the tray title (no second poll).
    state.poll_wake.notify_one();
    Ok(updated)
}

#[tauri::command]
pub async fn check_github_release_cmd(app: AppHandle) -> Result<GitHubReleaseInfo, String> {
    let info = updater::check_github_release().await;
    if info.has_update {
        let _ = app.emit_to(
            EventTarget::webview_window("popover"),
            "cockpit://update-available",
            &info,
        );
    }
    Ok(info)
}

#[tauri::command]
pub fn open_main_window(app: AppHandle, state: State<'_, Arc<CockpitState>>) {
    tray::show_main_window_internal(&app, &state);
    state.wake_on_window_shown();
}

#[tauri::command]
pub fn open_main_tab(tab: String, app: AppHandle, state: State<'_, Arc<CockpitState>>) {
    let target = if NAV_TABS.contains(&tab.as_str()) {
        tab
    } else {
        "overview".to_string()
    };
    tray::show_main_window_internal(&app, &state);
    let _ = app.emit_to(
        EventTarget::webview_window("main"),
        "cockpit://navigate-tab",
        target,
    );
    state.wake_on_window_shown();
}

#[tauri::command]
pub fn collapse_to_tray(app: AppHandle) {
    tray::collapse_to_tray_internal(&app);
}

#[tauri::command]
pub fn hide_popover(app: AppHandle) {
    tray::hide_popover_animated(&app);
}

#[tauri::command]
pub fn quit_app(app: AppHandle) {
    app.exit(0);
}
