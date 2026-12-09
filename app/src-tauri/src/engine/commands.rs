use super::helper_client::{self, ClientError};
use super::install;
use super::models::{EnginePhase, EngineStatus};
use super::protocol::{Command, StartArgs};
use crate::mihomo::connections::{self, ConnectionsSnapshot};
use crate::mihomo::proxies::{self, ProxyCatalog};
use crate::platform::{sys_proxy, tun_guard};
use crate::state::CockpitState;
use crate::storage;
use crate::subscription::{
    compose,
    models::{BypassEntry, CustomConfig, ALLOWED_MODES},
    parser::parse_subscription_content,
};

fn sys_proxy_bypass(entries: &[BypassEntry]) -> Vec<String> {
    entries
        .iter()
        .filter(|e| e.enabled)
        .filter_map(|e| match e.kind.as_str() {
            "domain" | "cidr" => Some(e.value.clone()),
            "suffix" => Some(format!("*.{}", e.value)),
            _ => None,
        })
        .collect()
}
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

const BUSY: &str = "引擎正在处理上一个操作，请稍候";

struct Composed {
    profile_id: String,
    profile_name: String,
    yaml: String,
    cfg: CustomConfig,
}

fn compose_for_engine(
    requested: Option<String>,
    remembered: Option<String>,
) -> Result<Composed, String> {
    let metas = storage::load_subscriptions_meta();
    let known = |id: &String| metas.iter().any(|m| &m.id == id);
    let id = requested
        .filter(known)
        .or(remembered.filter(known))
        .or_else(|| {
            metas
                .iter()
                .find(|m| m.node_count > 0 || m.format == "clash")
                .map(|m| m.id.clone())
        })
        .ok_or("还没有可用的订阅：请先在「配置」中导入订阅")?;
    storage::validate_profile_id(&id)?;
    let name = metas
        .iter()
        .find(|m| m.id == id)
        .map(|m| m.name.clone())
        .unwrap_or_default();
    let raw = storage::load_profile_raw(&id)?;
    let parsed = parse_subscription_content(&raw)?;
    if parsed.proxies.is_empty() && parsed.provider_count == 0 {
        return Err(format!("订阅「{name}」中没有可用节点或代理集合"));
    }
    let mut cfg = storage::load_custom_config();
    cfg.dns_enable = true;
    if !cfg.tun_enable && !cfg.system_proxy {
        cfg.tun_enable = true;
    }
    let composed =
        compose::compose_for_profile(&cfg, Some(&raw), Some(&parsed.format), &parsed.proxies);
    if let Some(issue) = composed.issues.iter().find(|i| i.severity == "error") {
        return Err(format!("自定义配置有误：{}", issue.message));
    }
    Ok(Composed {
        profile_id: id,
        profile_name: name,
        yaml: composed.yaml,
        cfg,
    })
}

fn helper_error(e: ClientError) -> String {
    match e {
        ClientError::Unavailable => "网络服务未安装或未运行".into(),
        other => other.to_string(),
    }
}

async fn clear_cached_leak(app: &AppHandle, state: &CockpitState) {
    let mut guard = state.latest_leak.write().await;
    if guard.take().is_some() {
        let _ = app.emit(
            "cockpit://leak-updated",
            Option::<crate::models::LeakCheckResult>::None,
        );
    }
}

async fn reload_running_locked(app: &AppHandle, state: &CockpitState) -> Result<(), String> {
    let cur = state.engine.snapshot().await;
    let remembered = state.settings.read().await.engine_profile_id.clone();
    let req_id = cur.profile_id.clone();
    let composed = tokio::task::spawn_blocking(move || compose_for_engine(req_id, remembered))
        .await
        .map_err(|e| e.to_string())??;
    let resp = helper_client::request(Command::Start(StartArgs {
        config: composed.yaml,
    }))
    .await
    .map_err(helper_error)?;
    if !resp.ok {
        return Err(resp.error.unwrap_or_else(|| "内核热重载失败".into()));
    }
    if let Err(err) = sys_proxy::set(
        composed.cfg.system_proxy,
        composed.cfg.mixed_port,
        &sys_proxy_bypass(&composed.cfg.bypass),
    )
    .await
    {
        storage::log::record("warn", &format!("system proxy sync failed on reload: {err}"));
    }
    state
        .engine
        .set_profile(app, Some(composed.profile_id), Some(composed.profile_name))
        .await;
    state.engine.sync_config(app, &composed.cfg).await;
    clear_cached_leak(app, state).await;
    state.poll_wake.notify_one();
    Ok(())
}

/// Re-composes and hot-reloads the running Clearpath core through the privileged helper.
/// Returns `Ok(true)` if reloaded, `Ok(false)` if the engine is not currently running.
pub async fn reload_if_running(app: &AppHandle, state: &Arc<CockpitState>) -> Result<bool, String> {
    if state.engine.snapshot().await.phase != EnginePhase::Running {
        let cfg = tokio::task::spawn_blocking(storage::load_custom_config)
            .await
            .map_err(|e| e.to_string())?;
        state.engine.sync_config(app, &cfg).await;
        return Ok(false);
    }
    let _op = state.engine.op_lock.try_lock().map_err(|_| BUSY)?;
    if state.engine.snapshot().await.phase != EnginePhase::Running {
        return Ok(false);
    }
    reload_running_locked(app, state).await?;
    let _ = state.engine.refresh(app).await;
    Ok(true)
}

#[tauri::command]
pub async fn engine_status(
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<EngineStatus, String> {
    Ok(state.engine.refresh(&app).await)
}

#[tauri::command]
pub async fn engine_install_helper(
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<EngineStatus, String> {
    let _op = state.engine.op_lock.try_lock().map_err(|_| BUSY)?;
    state
        .engine
        .set_in_flight(&app, Some(EnginePhase::Installing))
        .await;
    let res = install::install().await;
    if res.is_ok() {
        for _ in 0..30 {
            if helper_client::request(Command::Version).await.is_ok() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }
    state.engine.set_in_flight(&app, None).await;
    res?;
    Ok(state.engine.refresh(&app).await)
}

#[tauri::command]
pub async fn engine_uninstall_helper(
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<EngineStatus, String> {
    let _op = state.engine.op_lock.try_lock().map_err(|_| BUSY)?;
    let _ = sys_proxy::set(false, 7897, &[]).await;
    match helper_client::request(Command::Uninstall).await {
        Ok(resp) if resp.ok => tokio::time::sleep(Duration::from_millis(600)).await,
        _ => install::uninstall().await?,
    }
    state.engine.set_in_flight(&app, None).await;
    Ok(state.engine.refresh(&app).await)
}

#[tauri::command]
pub async fn engine_start(
    profile_id: Option<String>,
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<EngineStatus, String> {
    let _op = state.engine.op_lock.try_lock().map_err(|_| BUSY)?;
    let remembered = state.settings.read().await.engine_profile_id.clone();
    let composed = tokio::task::spawn_blocking(move || compose_for_engine(profile_id, remembered))
        .await
        .map_err(|e| e.to_string())??;

    let already_running = state.engine.refresh(&app).await.phase == EnginePhase::Running;
    if !already_running {
        if composed.cfg.tun_enable {
            if let Some(iface) = tun_guard::detect_foreign_tunnel().await {
                storage::log::record("warn", &format!("engine start refused: foreign tunnel {iface}"));
                return Err(tun_guard::conflict_message(&iface));
            }
        }
        if let Some(port_msg) = tun_guard::detect_port_conflict(composed.cfg.mixed_port).await {
            storage::log::record("warn", &format!("engine start refused: {port_msg}"));
            return Err(port_msg);
        }
        if !composed.cfg.system_proxy {
            if let Some(proxy_msg) = sys_proxy::foreign_proxy_conflict(composed.cfg.mixed_port).await
            {
                storage::log::record("warn", &format!("engine start refused: {proxy_msg}"));
                return Err(proxy_msg);
            }
        }
    }

    state
        .engine
        .set_in_flight(&app, Some(EnginePhase::Starting))
        .await;
    let res = helper_client::request(Command::Start(StartArgs {
        config: composed.yaml,
    }))
    .await;
    state.engine.set_in_flight(&app, None).await;
    let resp = res.map_err(helper_error)?;
    if !resp.ok {
        state.engine.refresh(&app).await;
        return Err(resp.error.unwrap_or_else(|| "内核启动失败".into()));
    }
    if let Err(err) = sys_proxy::set(
        composed.cfg.system_proxy,
        composed.cfg.mixed_port,
        &sys_proxy_bypass(&composed.cfg.bypass),
    )
    .await
    {
        storage::log::record("warn", &format!("system proxy apply failed on start: {err}"));
    }
    state
        .engine
        .set_profile(&app, Some(composed.profile_id.clone()), Some(composed.profile_name))
        .await;
    state.engine.sync_config(&app, &composed.cfg).await;
    let snapshot = {
        let mut settings = state.settings.write().await;
        settings.engine_profile_id = Some(composed.profile_id);
        settings.clone()
    };
    let gen = storage::SETTINGS_SAVE.bump();
    let _ = tokio::task::spawn_blocking(move || {
        storage::SETTINGS_SAVE.save_if_latest(gen, || storage::save_settings(&snapshot))
    })
    .await;
    clear_cached_leak(&app, &state).await;
    state.poll_wake.notify_one();
    Ok(state.engine.refresh(&app).await)
}

#[tauri::command]
pub async fn engine_stop(
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<EngineStatus, String> {
    let _op = state.engine.op_lock.try_lock().map_err(|_| BUSY)?;
    let port = state.engine.snapshot().await.mixed_port;
    if let Err(err) = sys_proxy::set(false, port, &[]).await {
        storage::log::record("warn", &format!("system proxy cleanup failed on stop: {err}"));
    }
    let resp = helper_client::request(Command::Stop)
        .await
        .map_err(helper_error)?;
    if !resp.ok {
        return Err(resp.error.unwrap_or_else(|| "停止失败".into()));
    }
    clear_cached_leak(&app, &state).await;
    state.poll_wake.notify_one();
    Ok(state.engine.refresh(&app).await)
}

#[tauri::command]
pub async fn engine_set_mode(
    mode: String,
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<EngineStatus, String> {
    if !ALLOWED_MODES.contains(&mode.as_str()) {
        return Err("未知的出站模式".into());
    }
    let _op = state.engine.op_lock.try_lock().map_err(|_| BUSY)?;
    let prev = state.engine.snapshot().await;
    let persisted = mode.clone();
    let gen = storage::CUSTOM_CONFIG_SAVE.bump();
    tokio::task::spawn_blocking(move || {
        let mut cfg = storage::load_custom_config();
        cfg.mode = persisted;
        storage::CUSTOM_CONFIG_SAVE.save_if_latest(gen, || storage::save_custom_config(&cfg))
    })
    .await
    .map_err(|e| e.to_string())??;
    state.engine.set_mode(&app, &mode).await;
    if prev.phase == EnginePhase::Running {
        crate::mihomo::set_mode(&mode).await?;
        // Switching to/from direct changes DNS nameservers + respect-rules and flushes OS DNS cache.
        if prev.mode == "direct" || mode == "direct" {
            reload_running_locked(&app, &state).await?;
        } else {
            clear_cached_leak(&app, &state).await;
            state.poll_wake.notify_one();
        }
    }
    Ok(state.engine.refresh(&app).await)
}

#[tauri::command]
pub async fn engine_set_tun(
    enabled: bool,
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<EngineStatus, String> {
    let _op = state.engine.op_lock.try_lock().map_err(|_| BUSY)?;
    let prev = state.engine.snapshot().await;
    if enabled && !prev.tun_enabled {
        if let Some(iface) = tun_guard::detect_foreign_tunnel().await {
            return Err(tun_guard::conflict_message(&iface));
        }
    }
    let gen = storage::CUSTOM_CONFIG_SAVE.bump();
    let cfg = tokio::task::spawn_blocking(move || -> Result<CustomConfig, String> {
        let mut cfg = storage::load_custom_config();
        cfg.tun_enable = enabled;
        storage::CUSTOM_CONFIG_SAVE.save_if_latest(gen, || storage::save_custom_config(&cfg))?;
        Ok(cfg)
    })
    .await
    .map_err(|e| e.to_string())??;
    state.engine.sync_config(&app, &cfg).await;
    if prev.phase == EnginePhase::Running {
        reload_running_locked(&app, &state).await?;
    }
    Ok(state.engine.refresh(&app).await)
}

#[tauri::command]
pub async fn engine_set_system_proxy(
    enabled: bool,
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<EngineStatus, String> {
    let _op = state.engine.op_lock.try_lock().map_err(|_| BUSY)?;
    let prev = state.engine.snapshot().await;
    let gen = storage::CUSTOM_CONFIG_SAVE.bump();
    let cfg = tokio::task::spawn_blocking(move || -> Result<CustomConfig, String> {
        let mut cfg = storage::load_custom_config();
        cfg.system_proxy = enabled;
        storage::CUSTOM_CONFIG_SAVE.save_if_latest(gen, || storage::save_custom_config(&cfg))?;
        Ok(cfg)
    })
    .await
    .map_err(|e| e.to_string())??;
    if prev.phase == EnginePhase::Running {
        sys_proxy::set(enabled, cfg.mixed_port, &sys_proxy_bypass(&cfg.bypass)).await?;
        clear_cached_leak(&app, &state).await;
        state.poll_wake.notify_one();
    } else if !enabled {
        let _ = sys_proxy::set(false, cfg.mixed_port, &[]).await;
    }
    state.engine.sync_config(&app, &cfg).await;
    Ok(state.engine.refresh(&app).await)
}

#[tauri::command]
pub async fn proxy_catalog() -> Result<ProxyCatalog, String> {
    Ok(proxies::catalog().await)
}

#[tauri::command]
pub async fn proxy_select(
    group: String,
    name: String,
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<ProxyCatalog, String> {
    let catalog = proxies::select(&group, &name).await?;
    clear_cached_leak(&app, &state).await;
    state.poll_wake.notify_one();
    Ok(catalog)
}

#[tauri::command]
pub async fn proxy_test(group: String) -> Result<ProxyCatalog, String> {
    Ok(proxies::test_group(&group).await)
}

#[tauri::command]
pub async fn list_connections() -> Result<ConnectionsSnapshot, String> {
    Ok(connections::list().await)
}

#[tauri::command]
pub async fn close_connection(id: String) -> Result<(), String> {
    connections::close(&id).await
}

#[tauri::command]
pub async fn close_all_connections() -> Result<(), String> {
    connections::close_all().await
}

/// Exit hook for the opt-in "stop TUN on quit" setting; bounded so quitting never hangs.
pub fn stop_on_exit() {
    tauri::async_runtime::block_on(async {
        let _ = tokio::time::timeout(Duration::from_secs(2), sys_proxy::set(false, 7897, &[])).await;
        let _ = tokio::time::timeout(Duration::from_secs(4), helper_client::request(Command::Stop))
            .await;
    });
}
