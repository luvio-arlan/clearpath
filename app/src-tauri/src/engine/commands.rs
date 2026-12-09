use super::helper_client::{self, ClientError};
use super::models::{EnginePhase, EngineStatus};
use super::protocol::{Command, StartArgs};
use super::install;
use crate::mihomo::proxies::{self, ProxyCatalog};
use crate::platform::tun_guard;
use crate::state::CockpitState;
use crate::storage;
use crate::subscription::{compose, models::ALLOWED_MODES, parser::parse_subscription_content};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, State};

const BUSY: &str = "引擎正在处理上一个操作，请稍候";

struct Composed {
    profile_id: String,
    profile_name: String,
    yaml: String,
}

/// Picks the requested profile, else the remembered one, else the first with nodes; TUN forced on.
fn compose_for_engine(requested: Option<String>, remembered: Option<String>) -> Result<Composed, String> {
    let metas = storage::load_subscriptions_meta();
    let known = |id: &String| metas.iter().any(|m| &m.id == id);
    let id = requested
        .filter(known)
        .or(remembered.filter(known))
        .or_else(|| metas.iter().find(|m| m.node_count > 0).map(|m| m.id.clone()))
        .ok_or("还没有可用的订阅：请先在「配置」中导入订阅")?;
    storage::validate_profile_id(&id)?;
    let name = metas.iter().find(|m| m.id == id).map(|m| m.name.clone()).unwrap_or_default();
    let proxies = parse_subscription_content(&storage::load_profile_raw(&id)?)?.proxies;
    if proxies.is_empty() {
        return Err(format!("订阅「{name}」中没有可用节点"));
    }
    let mut cfg = storage::load_custom_config();
    cfg.tun_enable = true;
    cfg.dns_enable = true;
    let composed = compose::compose_clash_yaml(&cfg, &proxies);
    if let Some(issue) = composed.issues.iter().find(|i| i.severity == "error") {
        return Err(format!("自定义配置有误：{}", issue.message));
    }
    Ok(Composed { profile_id: id, profile_name: name, yaml: composed.yaml })
}

fn helper_error(e: ClientError) -> String {
    match e {
        ClientError::Unavailable => "网络服务未安装或未运行".into(),
        other => other.to_string(),
    }
}

#[tauri::command]
pub async fn engine_status(app: AppHandle, state: State<'_, Arc<CockpitState>>) -> Result<EngineStatus, String> {
    Ok(state.engine.refresh(&app).await)
}

#[tauri::command]
pub async fn engine_install_helper(app: AppHandle, state: State<'_, Arc<CockpitState>>) -> Result<EngineStatus, String> {
    let _op = state.engine.op_lock.try_lock().map_err(|_| BUSY)?;
    state.engine.set_in_flight(&app, Some(EnginePhase::Installing)).await;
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
pub async fn engine_uninstall_helper(app: AppHandle, state: State<'_, Arc<CockpitState>>) -> Result<EngineStatus, String> {
    let _op = state.engine.op_lock.try_lock().map_err(|_| BUSY)?;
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
    if state.engine.refresh(&app).await.phase != EnginePhase::Running {
        if let Some(iface) = tun_guard::detect_foreign_tunnel().await {
            storage::log::record("warn", &format!("engine start refused: foreign tunnel {iface}"));
            return Err(tun_guard::conflict_message(&iface));
        }
    }
    let remembered = state.settings.read().await.engine_profile_id.clone();
    let composed = tokio::task::spawn_blocking(move || compose_for_engine(profile_id, remembered))
        .await
        .map_err(|e| e.to_string())??;
    state.engine.set_in_flight(&app, Some(EnginePhase::Starting)).await;
    let res = helper_client::request(Command::Start(StartArgs { config: composed.yaml })).await;
    state.engine.set_in_flight(&app, None).await;
    let resp = res.map_err(helper_error)?;
    if !resp.ok {
        state.engine.refresh(&app).await;
        return Err(resp.error.unwrap_or_else(|| "内核启动失败".into()));
    }
    state.engine.set_profile(Some(composed.profile_id.clone()), Some(composed.profile_name)).await;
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
    state.poll_wake.notify_one();
    Ok(state.engine.refresh(&app).await)
}

#[tauri::command]
pub async fn engine_stop(app: AppHandle, state: State<'_, Arc<CockpitState>>) -> Result<EngineStatus, String> {
    let _op = state.engine.op_lock.try_lock().map_err(|_| BUSY)?;
    let resp = helper_client::request(Command::Stop).await.map_err(helper_error)?;
    if !resp.ok {
        return Err(resp.error.unwrap_or_else(|| "停止失败".into()));
    }
    state.poll_wake.notify_one();
    Ok(state.engine.refresh(&app).await)
}

#[tauri::command]
pub async fn engine_set_mode(mode: String, app: AppHandle, state: State<'_, Arc<CockpitState>>) -> Result<EngineStatus, String> {
    if !ALLOWED_MODES.contains(&mode.as_str()) {
        return Err("未知的出站模式".into());
    }
    let persisted = mode.clone();
    let gen = storage::CUSTOM_CONFIG_SAVE.bump();
    tokio::task::spawn_blocking(move || {
        let mut cfg = storage::load_custom_config();
        cfg.mode = persisted;
        storage::CUSTOM_CONFIG_SAVE.save_if_latest(gen, || storage::save_custom_config(&cfg))
    })
    .await
    .map_err(|e| e.to_string())??;
    state.engine.set_mode(&mode).await;
    if state.engine.snapshot().await.phase == EnginePhase::Running {
        crate::mihomo::set_mode(&mode).await?;
    }
    Ok(state.engine.refresh(&app).await)
}

#[tauri::command]
pub async fn proxy_catalog() -> Result<ProxyCatalog, String> {
    Ok(proxies::catalog().await)
}

#[tauri::command]
pub async fn proxy_select(group: String, name: String, state: State<'_, Arc<CockpitState>>) -> Result<ProxyCatalog, String> {
    let catalog = proxies::select(&group, &name).await?;
    state.poll_wake.notify_one();
    Ok(catalog)
}

#[tauri::command]
pub async fn proxy_test(group: String) -> Result<ProxyCatalog, String> {
    Ok(proxies::test_group(&group).await)
}

/// Exit hook for the opt-in "stop TUN on quit" setting; bounded so quitting never hangs.
pub fn stop_on_exit() {
    tauri::async_runtime::block_on(async {
        let _ = tokio::time::timeout(Duration::from_secs(4), helper_client::request(Command::Stop)).await;
    });
}
