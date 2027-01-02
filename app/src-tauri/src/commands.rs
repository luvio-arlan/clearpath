use crate::demo;
use crate::exit_detect;
use crate::exit_profile::{self, ExitProfileSnapshot};
use crate::local_probe;
use crate::models::{
    AiProbeResult, AppSettings, AppSettingsPatch, AuditReport, CachedDiagnostics,
    CarrierQualitySnapshot, DetectedExitNode, HandoffPayload, HistoryBucket,
    IpCareNodeState, IpIntelKeysPatch, IpIntelKeysStatus, LeakCheckResult, LocalWifiReport,
    NodeConfig, StabilityReport, TelemetrySnapshot, WifiQuickFixResult,
};
use crate::panel_tunnel;
use crate::jobs;
use crate::poller;
use crate::state::{self, CockpitState};
use crate::storage;
use crate::updater;
use crate::wifi;
use tauri_plugin_autostart::ManagerExt;

pub use crate::ai_bridge::commands::*;
pub(crate) use crate::inspect::*;
pub use crate::engine::commands::*;
pub use crate::subscription::commands::*;
pub use crate::deep_link::commands::*;
pub use crate::webdav::*;
pub use crate::window_commands::*;
use crate::xui;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, EventTarget, State};

const REFRESH_COALESCE_MS: i64 = 1500;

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
    poller::set_demo_mode(&app, &state, false).await;
    poller::activate_node_state(&app, &state, Some(node_id)).await;
    poller::spawn_forced_poll(&app, &state);
    Ok(())
}

#[tauri::command]
pub async fn detect_current_exit_node(
    state: State<'_, Arc<CockpitState>>,
) -> Result<DetectedExitNode, String> {
    let mut detected = exit_detect::detect_current_exit_node().await?;
    detected.already_exists = state
        .nodes
        .read()
        .await
        .iter()
        .any(|n| n.host == detected.host);
    Ok(detected)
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
    xui::evict_client(&node.id);
    local_probe::evict_node(&node.id, &node.host);
    panel_tunnel::forget(&node.id).await;
    let state = Arc::clone(&state);
    {
        let mut guard = state.nodes.write().await;
        *guard = nodes.clone();
    }
    let _ = app.emit("cockpit://nodes-updated", &nodes);
    poller::set_demo_mode(&app, &state, false).await;
    poller::activate_node_state(&app, &state, Some(node.id.clone())).await;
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
    let removed_host = state
        .nodes
        .read()
        .await
        .iter()
        .find(|n| n.id == node_id)
        .map(|n| n.host.to_owned());
    let id = node_id.clone();
    let nodes = tokio::task::spawn_blocking(move || storage::remove_node(&id))
        .await
        .map_err(|e| format!("移除节点失败: {e}"))??;
    {
        let mut guard = state.nodes.write().await;
        *guard = nodes.clone();
    }
    xui::evict_client(&node_id);
    if let Some(host) = removed_host.as_deref() {
        local_probe::evict_node(&node_id, host);
    }
    panel_tunnel::forget(&node_id).await;
    state.last_rtt_method.write().await.remove(&node_id);
    {
        let mut leak_guard = state.latest_leak.write().await;
        if leak_guard.as_ref().and_then(|l| l.node_id.as_deref()) == Some(node_id.as_str()) {
            *leak_guard = None;
        }
    }
    {
        let mut hist = state.history.write().await;
        hist.remove_node(&node_id);
        if let Some(buckets) = hist.take_persist_snapshot(true) {
            let gen = storage::HISTORY_SAVE.bump();
            tokio::task::spawn_blocking(move || {
                storage::log::warn_on_err(
                    "save_history_buckets",
                    storage::HISTORY_SAVE.save_if_latest(gen, || storage::save_history_buckets(&buckets)),
                );
            });
        }
    }
    {
        let mut stab = state.stability.write().await;
        stab.remove_node(&node_id);
        if let Some(map) = stab.take_persist_snapshot(true) {
            let gen = storage::STABILITY_SAVE.bump();
            tokio::task::spawn_blocking(move || {
                storage::log::warn_on_err(
                    "save_stability_store",
                    storage::STABILITY_SAVE.save_if_latest(gen, || storage::save_stability_store(&map)),
                );
            });
        }
    }
    {
        let mut carrier_hist = state.carrier_history.write().await;
        carrier_hist.remove_node(&node_id);
        if let Some(map) = carrier_hist.take_persist_snapshot() {
            let gen = storage::CARRIER_SAVE.bump();
            tokio::task::spawn_blocking(move || {
                storage::log::warn_on_err(
                    "save_carrier_history",
                    storage::CARRIER_SAVE.save_if_latest(gen, || storage::save_carrier_history(&map)),
                );
            });
        }
    }
    {
        let mut audit_map = state.audit_reports.write().await;
        if audit_map.remove(&node_id).is_some() {
            let persist = audit_map.clone();
            let gen = storage::AUDIT_SAVE.bump();
            tokio::task::spawn_blocking(move || {
                storage::log::warn_on_err(
                    "save_audit_reports",
                    storage::AUDIT_SAVE.save_if_latest(gen, || storage::save_audit_reports(&persist)),
                );
            });
        }
    }
    state.auto_audited_nodes.lock().await.remove(&node_id);
    let ip_care_cleanup = {
        let mut store = state.ip_care_store.write().await;
        if store.remove(&node_id).is_some() {
            Some((storage::IP_CARE_SAVE.bump(), store.clone()))
        } else {
            None
        }
    };
    if let Some((gen, snapshot)) = ip_care_cleanup {
        let res = tokio::task::spawn_blocking(move || {
            storage::IP_CARE_SAVE.save_if_latest(gen, || storage::save_ip_care_store(&snapshot))
        })
        .await;
        match res {
            Ok(Ok(())) => {}
            Ok(Err(e)) => storage::log::record("warn", &format!("cleanup ip_care_store: {e}")),
            Err(e) => storage::log::record("warn", &format!("cleanup ip_care_store join: {e}")),
        }
    }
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
pub async fn rename_node(
    node_id: String,
    name: String,
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<Vec<NodeConfig>, String> {
    let _change = state.node_change_lock.lock().await;
    let nodes = tokio::task::spawn_blocking(move || storage::rename_node(&node_id, &name))
        .await
        .map_err(|e| format!("重命名节点失败: {e}"))??;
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
pub fn get_live_traffic_history() -> Vec<crate::mihomo::LiveTrafficEvent> {
    crate::mihomo::live_traffic_history()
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
    Ok(store.get_24h_buckets(&id, crate::clock::now_ms()))
}

#[tauri::command]
pub async fn get_stability_report(
    node_id: Option<String>,
    range: Option<String>,
    state: State<'_, Arc<CockpitState>>,
) -> Result<StabilityReport, String> {
    let range_str = range.as_deref().unwrap_or("24h");
    let demo_mode = state.settings.read().await.demo_mode;
    let target_id = match node_id {
        Some(id) if !id.is_empty() => Some(id),
        _ => state.active_node_id.read().await.clone(),
    };
    if demo_mode || target_id.is_none() || target_id.as_deref() == Some(demo::DEMO_NODE_ID) {
        return Ok(demo::build_demo_stability_report(range_str));
    }
    let id = target_id.unwrap_or_default();
    let now_ms = crate::clock::now_ms();
    let minute_buckets = if range_str == "24h" {
        state.history.read().await.get_24h_minute_buckets(&id, now_ms)
    } else {
        Vec::new()
    };
    let stab = state.stability.read().await;
    Ok(stab.build_report(&id, range_str, now_ms, &minute_buckets))
}

#[tauri::command]
pub async fn trigger_refresh(
    app: AppHandle,
    force_clients: Option<bool>,
    state: State<'_, Arc<CockpitState>>,
) -> Result<Option<TelemetrySnapshot>, String> {
    if !state.settings.read().await.demo_mode {
        if let Some(id) = state.active_node_id.read().await.clone() {
            panel_tunnel::clear_backoff(&id).await;
        }
    }
    if force_clients == Some(true) {
        poller::poll_once(&app, &state, false, true).await;
        return Ok(state.latest_snapshot.read().await.clone());
    }
    let panel_disconnected = |snap: &TelemetrySnapshot| {
        xui::panel_is_monitored(&snap.xui) && !snap.xui.connected
    };
    if let Some(snap) = poller::recent_snapshot(&state, REFRESH_COALESCE_MS)
        .await
        .filter(|s| !panel_disconnected(s))
    {
        return Ok(Some(snap));
    }
    if state.poll_lock.try_lock().is_err() {
        drop(state.poll_lock.lock().await);
        if let Some(snap) = poller::recent_snapshot(&state, REFRESH_COALESCE_MS)
            .await
            .filter(|s| !panel_disconnected(s))
        {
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
    jobs::run_leak_check_once(&app, &state, false)
        .await
        .ok_or_else(|| "防泄露检测未完成".into())
}

#[tauri::command]
pub async fn probe_exit_profile_cmd(
    force: Option<bool>,
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<ExitProfileSnapshot, String> {
    let force = force.unwrap_or(false);
    let _guard = state.exit_profile_lock.lock().await;
    let mut attempt = 0;
    let mut retried_incomplete = false;
    let changed = "线路已切换，请重新检测出口";
    let (epoch, result) = loop {
        attempt += 1;
        if attempt > 3 {
            return Err(changed.into());
        }
        state.engine.wait_settled(crate::engine::SETTLE_LIMIT).await;
        let epoch = state.engine.net_epoch();
        let leaf = crate::mihomo::proxies::active_route().await.leaf;
        if !force {
            let cache = state.latest_exit_profile.read().await;
            if let Some((saved_epoch, hit)) = cache.as_ref() {
                if *saved_epoch == epoch && epoch == state.engine.net_epoch()
                    && exit_profile::snapshot_reusable(hit, crate::clock::now_ms(), leaf.as_deref())
                {
                    return Ok(hit.clone());
                }
            }
        }
        if epoch != state.engine.net_epoch() {
            continue;
        }
        let result = exit_profile::probe_exit_profile(force, leaf, |partial| {
            if state.engine.net_epoch() == epoch {
                state::emit_to_visible_windows(&app, "cockpit://exit-profile-updated", &Some(partial));
            }
        }).await;
        if state.engine.net_epoch() != epoch {
            continue;
        }
        if exit_profile::snapshot_incomplete(&result) && !retried_incomplete && attempt < 3 {
            retried_incomplete = true;
            tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
            continue;
        }
        let mut cache = state.latest_exit_profile.write().await;
        if state.engine.net_epoch() != epoch {
            continue;
        }
        *cache = (!exit_profile::snapshot_incomplete(&result) && result.error.is_none())
            .then(|| (epoch, result.clone()));
        break (epoch, result);
    };
    if let Some(overseas) = result.overseas.as_ref() {
        let (started_demo, target_node_id, matches_vps_ip) = {
            let demo = state.settings.read().await.demo_mode;
            let nodes = state.nodes.read().await;
            let active_id = state.active_node_id.read().await;
            let node = (!demo)
                .then(|| active_id.as_deref().and_then(|id| nodes.iter().find(|n| n.id == id)))
                .flatten();
            match node {
                Some(n) => (demo, Some(n.id.clone()), Some(n.host == overseas.ip)),
                None => (demo, None, None),
            }
        };
        let leak = LeakCheckResult::from_exit(
            target_node_id.clone(),
            Some(overseas.ip.clone()),
            result.ipv6_leak,
            matches_vps_ip,
            result.checked_at.clone(),
        )
        .with_ipv6_detail(result.ipv6_status.clone(), result.exit_ipv6.clone(), result.ipv6_summary.clone());
        jobs::apply_leak_result(
            &app,
            &state,
            leak,
            started_demo,
            target_node_id.as_deref(),
            epoch,
        )
        .await;
    }
    if state.engine.net_epoch() != epoch {
        return Err(changed.into());
    }
    state::emit_to_visible_windows(&app, "cockpit://exit-profile-updated", &Some(&result));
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
    let (previous, candidate) = {
        let guard = state.settings.read().await;
        let previous = guard.clone();
        let mut next = previous.clone();
        patch.apply_to(&mut next);
        next.inbox_dir = storage::inbox_dir().to_string_lossy().to_string();
        next.normalize();
        (previous, next)
    };
    let to_save = candidate.clone();
    let gen = storage::SETTINGS_SAVE.bump();
    tokio::task::spawn_blocking(move || {
        storage::SETTINGS_SAVE.save_if_latest(gen, || storage::save_settings(&to_save))
    })
    .await
    .map_err(|e| format!("保存设置失败: {e}"))??;

    if let Some(enabled) = patch.global_shortcuts {
        crate::shortcuts::apply(&app, enabled);
    }
    if let Some(enabled) = patch.launch_at_login {
        let handle = app.clone();
        let os_res = tokio::task::spawn_blocking(move || {
            if enabled {
                handle.autolaunch().enable()
            } else {
                handle.autolaunch().disable()
            }
        })
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r.map_err(|e| format!("系统拒绝更改登录启动设置: {e}")));
        if let Err(err) = os_res {
            let revert = previous.clone();
            let revert_gen = storage::SETTINGS_SAVE.bump();
            let _ = tokio::task::spawn_blocking(move || {
                storage::SETTINGS_SAVE.save_if_latest(revert_gen, || storage::save_settings(&revert))
            })
            .await;
            return Err(err);
        }
    }

    let prev_demo = previous.demo_mode;
    let final_settings = {
        let mut guard = state.settings.write().await;
        // 保留期间由引擎并发写入的 engine_profile_id，避免设置保存覆盖活跃订阅。
        let engine_profile_id = guard.engine_profile_id.clone();
        *guard = candidate.clone();
        guard.engine_profile_id = engine_profile_id;
        guard.clone()
    };
    if patch.theme.is_some() {
        crate::platform::window::sync_window_appearance(&app, &final_settings.theme);
    }
    let _ = app.emit("cockpit://settings-updated", &final_settings);
    if prev_demo != final_settings.demo_mode {
        let state = Arc::clone(&state);
        let active_id = state.active_node_id.read().await.clone();
        poller::activate_node_state(&app, &state, active_id).await;
        if final_settings.demo_mode {
            jobs::spawn_auto_audit_if_needed(app.clone(), Arc::clone(&state), None, 1);
        }
    }
    state.poll_wake.notify_one();
    Ok(final_settings)
}

#[tauri::command]
pub async fn prepare_for_update(state: State<'_, Arc<CockpitState>>) -> Result<(), String> {
    let state = Arc::clone(state.inner());
    tokio::task::spawn_blocking(move || crate::persist_on_exit(&state)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_cached_release() -> Option<updater::ReleaseCheck> {
    updater::cached_release()
}

#[tauri::command]
pub async fn check_github_release_cmd(app: AppHandle, automatic: bool) -> Result<updater::ReleaseCheck, String> {
    let result = updater::check_github_release(automatic).await;
    if !result.cached && result.info.latest_version.is_some() {
        let _ = app.emit_to(EventTarget::webview_window("popover"), "cockpit://update-available", &result.info);
    }
    Ok(result)
}
