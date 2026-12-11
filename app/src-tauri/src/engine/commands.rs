use super::helper_client::{self, ClientError};
use super::install;
use super::models::{EnginePhase, EngineStatus};
use super::protocol::{Command, StartArgs};
use crate::mihomo::proxies::{self, ProxyCatalog};
use crate::platform::{sys_proxy, tun_guard};
use crate::state::{self, CockpitState};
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
    ensure_takeover: bool,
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
    if ensure_takeover && !cfg.tun_enable && !cfg.system_proxy {
        cfg.tun_enable = true;
        let gen = storage::CUSTOM_CONFIG_SAVE.bump();
        let _ = storage::CUSTOM_CONFIG_SAVE.save_if_latest(gen, || storage::save_custom_config(&cfg));
    }
    let pool = crate::subscription::chain_pool::load_chain_pool(&cfg, Some(&id), &parsed.proxies);
    let composed =
        compose::compose_for_profile(&cfg, Some(&raw), Some(&parsed.format), &parsed.proxies, &pool);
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

async fn clear_cached_leak(app: &AppHandle, state: &Arc<CockpitState>, recheck: bool) {
    state.engine.bump_net_epoch();
    crate::subscription::live::invalidate_delay_cache();
    crate::mihomo::trace::invalidate_exit_cache();
    *state.last_auto_leak_at.write().await = None;
    {
        let mut guard = state.latest_leak.write().await;
        if guard.take().is_some() {
            let _ = app.emit(
                "cockpit://leak-updated",
                Option::<crate::models::LeakCheckResult>::None,
            );
        }
    }
    let mut exit_guard = state.latest_exit_profile.write().await;
    if exit_guard.take().is_some() {
        state::emit_to_visible_windows(
            app,
            "cockpit://exit-profile-updated",
            &Option::<crate::exit_profile::ExitProfileSnapshot>::None,
        );
    }
    if recheck {
        crate::jobs::spawn_auto_leak_check_if_needed(app.clone(), Arc::clone(state), 1);
    }
}

async fn reload_running_locked(app: &AppHandle, state: &Arc<CockpitState>) -> Result<(), String> {
    let cur = state.engine.snapshot().await;
    let remembered = state.settings.read().await.engine_profile_id.clone();
    let req_id = cur.profile_id.clone();
    let composed = tokio::task::spawn_blocking(move || compose_for_engine(req_id, remembered, false))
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
    if composed.cfg.mode == "global" {
        proxies::sync_global_to_primary().await;
    }
    crate::panel_tunnel::reset_all().await;
    clear_cached_leak(app, state, composed.cfg.mode != "direct").await;
    state.poll_wake.notify_one();
    Ok(())
}

pub async fn reload_if_running(app: &AppHandle, state: &Arc<CockpitState>) -> Result<bool, String> {
    if state.engine.snapshot().await.phase != EnginePhase::Running {
        let cfg = tokio::task::spawn_blocking(storage::load_custom_config)
            .await
            .map_err(|e| e.to_string())?;
        state.engine.sync_config(app, &cfg).await;
        return Ok(false);
    }
    let my_gen = state.engine.bump_reload_gen();
    let _op = tokio::time::timeout(Duration::from_secs(15), state.engine.op_lock.lock())
        .await
        .map_err(|_| BUSY)?;
    if state.engine.current_reload_gen() != my_gen {
        return Ok(true);
    }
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

async fn install_and_wait(update: bool) -> Result<(), String> {
    install::install(update).await?;
    for _ in 0..30 {
        if helper_client::request(Command::Version).await.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn engine_install_helper(
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<EngineStatus, String> {
    let _op = state.engine.op_lock.try_lock().map_err(|_| BUSY)?;
    let update = state.engine.snapshot().await.helper_version.is_some();
    state
        .engine
        .set_in_flight(&app, Some(EnginePhase::Installing))
        .await;
    let res = install_and_wait(update).await;
    state.engine.set_in_flight(&app, None).await;
    res?;
    Ok(state.engine.refresh(&app).await)
}

/// 应用升级后网络服务过期：每个进程只自动发起一次授权，正在接管时更新完自动恢复连接。
pub async fn auto_update(app: AppHandle, state: Arc<CockpitState>) {
    let Ok(_op) = state.engine.op_lock.try_lock() else { return };
    let cur = state.engine.refresh(&app).await;
    if !(cur.update_available || cur.phase == EnginePhase::NeedsUpdate) || cur.phase.is_transient() {
        return;
    }
    if !state.engine.claim_auto_update() {
        return;
    }
    let resume = cur.phase.has_core();
    storage::log::record("info", &format!("helper auto-update from {:?} (resume={resume})", cur.helper_version));
    state.engine.set_in_flight(&app, Some(EnginePhase::Installing)).await;
    let res = install_and_wait(true).await;
    state.engine.set_in_flight(&app, None).await;
    if let Err(e) = &res {
        storage::log::record("warn", &format!("helper auto-update skipped: {e}"));
    }
    // 授权被取消时内核仍在运行；只有服务已被替换（或中途停掉）才需要恢复连接。
    if resume && state.engine.refresh(&app).await.phase == EnginePhase::Stopped {
        if let Err(e) = start_locked(&app, &state, cur.profile_id).await {
            storage::log::record("warn", &format!("resume after helper update failed: {e}"));
        }
    }
    state.engine.refresh(&app).await;
}

#[tauri::command]
pub async fn engine_uninstall_helper(
    app: AppHandle,
    state: State<'_, Arc<CockpitState>>,
) -> Result<EngineStatus, String> {
    let _op = state.engine.op_lock.try_lock().map_err(|_| BUSY)?;
    let cur = state.engine.snapshot().await;
    if engine_owns_network(cur.phase) {
        let _ = sys_proxy::set(false, cur.mixed_port, &[]).await;
    }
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
    start_locked(&app, &state, profile_id).await
}

async fn start_locked(app: &AppHandle, state: &Arc<CockpitState>, profile_id: Option<String>) -> Result<EngineStatus, String> {
    let app = app.clone();
    let state = Arc::clone(state);
    let already_running = state.engine.refresh(&app).await.phase == EnginePhase::Running;
    let remembered = state.settings.read().await.engine_profile_id.clone();
    let ensure_takeover = !already_running;
    let composed = tokio::task::spawn_blocking(move || compose_for_engine(profile_id, remembered, ensure_takeover))
        .await
        .map_err(|e| e.to_string())??;

    if !already_running {
        let check_tun = composed.cfg.tun_enable;
        let check_port = composed.cfg.mixed_port;
        let check_proxy = !composed.cfg.system_proxy;
        let (foreign_tun, port_conflict, proxy_conflict) = tokio::join!(
            async {
                if check_tun {
                    tun_guard::detect_foreign_tunnel().await
                } else {
                    None
                }
            },
            tun_guard::detect_port_conflict(check_port),
            async {
                if check_proxy {
                    sys_proxy::foreign_proxy_conflict(check_port).await
                } else {
                    None
                }
            }
        );
        if let Some(iface) = foreign_tun {
            storage::log::record("warn", &format!("engine start refused: foreign tunnel {iface}"));
            return Err(tun_guard::conflict_message(&iface));
        }
        if let Some(port_msg) = port_conflict {
            storage::log::record("warn", &format!("engine start refused: {port_msg}"));
            return Err(port_msg);
        }
        if let Some(proxy_msg) = proxy_conflict {
            storage::log::record("warn", &format!("engine start refused: {proxy_msg}"));
            return Err(proxy_msg);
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
    clear_cached_leak(&app, &state, composed.cfg.mode != "direct").await;
    let status = state.engine.refresh(&app).await;
    if composed.cfg.mode == "global" {
        proxies::sync_global_to_primary().await;
    }
    crate::panel_tunnel::reset_all().await;
    state.poll_wake.notify_one();
    Ok(status)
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
    crate::panel_tunnel::reset_all().await;
    clear_cached_leak(&app, &state, false).await;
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
        if prev.mode == "direct" || mode == "direct" {
            reload_running_locked(&app, &state).await?;
        } else {
            crate::panel_tunnel::reset_all().await;
            clear_cached_leak(&app, &state, true).await;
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
        clear_cached_leak(&app, &state, prev.mode != "direct").await;
        state.poll_wake.notify_one();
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
    clear_cached_leak(&app, &state, true).await;
    state.poll_wake.notify_one();
    Ok(catalog)
}

#[tauri::command]
pub async fn proxy_rules() -> Result<Option<Vec<crate::mihomo::LiveRule>>, String> {
    Ok(crate::mihomo::live_rules().await)
}

#[tauri::command]
pub async fn update_geo_data() -> Result<(), String> {
    crate::mihomo::update_geo_data().await
}

#[tauri::command]
pub async fn trace_route(host: String) -> Result<crate::mihomo::trace::RouteTrace, String> {
    crate::mihomo::trace::trace_host(&host).await
}

#[tauri::command]
pub async fn probe_node_exit(
    name: String,
    fresh: Option<bool>,
    host: Option<String>,
) -> Result<crate::exit_profile::ExitIpDetail, String> {
    let name = crate::validate::label(&name);
    if name.is_empty() {
        return Err("节点名称为空".into());
    }
    crate::mihomo::trace::probe_node_exit(&name, fresh.unwrap_or(false), host.as_deref()).await
}

#[tauri::command]
pub async fn proxy_test(group: String) -> Result<ProxyCatalog, String> {
    Ok(proxies::test_group(&group).await)
}

#[tauri::command]
pub async fn proxy_connections() -> Result<crate::mihomo::connections::ConnectionsSnapshot, String> {
    crate::mihomo::connections::list().await
}

#[tauri::command]
pub async fn proxy_close_connection(id: String) -> Result<(), String> {
    crate::mihomo::connections::close(&id).await
}

#[tauri::command]
pub async fn proxy_close_all_connections() -> Result<(), String> {
    crate::mihomo::connections::close_all().await
}

#[tauri::command]
pub async fn proxy_kernel_logs(after: u64, level: String) -> Result<crate::mihomo::logs::KernelLogBatch, String> {
    crate::mihomo::logs::poll(after, &level)
}

fn lan_ipv4(ip: std::net::IpAddr) -> Option<String> {
    match ip {
        std::net::IpAddr::V4(v4) if v4.is_private() => Some(v4.to_string()),
        _ => None,
    }
}

#[tauri::command]
pub async fn lan_address() -> Result<Option<String>, String> {
    // UDP connect() only consults the routing table; TUN (198.18/15) addresses are filtered out.
    let probe = || {
        ["8.8.8.8:53", "192.168.1.1:9", "192.168.0.1:9", "10.0.0.1:9", "172.16.0.1:9"]
            .iter()
            .find_map(|target| {
                let sock = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
                sock.connect(target).ok()?;
                lan_ipv4(sock.local_addr().ok()?.ip())
            })
    };
    tokio::task::spawn_blocking(probe).await.map_err(|e| e.to_string())
}

fn engine_owns_network(phase: EnginePhase) -> bool {
    matches!(phase, EnginePhase::Starting | EnginePhase::Running | EnginePhase::Recovering)
}

// 退出时仅回收本引擎占用的网络；未运行时绝不触碰系统代理（Clash Verge 默认同为 :7897）。
pub fn stop_on_exit(state: &CockpitState) {
    tauri::async_runtime::block_on(async {
        let cur = state.engine.snapshot().await;
        if !engine_owns_network(cur.phase) {
            return;
        }
        let _ = tokio::time::timeout(Duration::from_secs(2), sys_proxy::set(false, cur.mixed_port, &[])).await;
        let _ = tokio::time::timeout(Duration::from_secs(4), helper_client::request(Command::Stop))
            .await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_owned_phases_release_network_on_exit() {
        assert!(engine_owns_network(EnginePhase::Running));
        assert!(engine_owns_network(EnginePhase::Recovering));
        for idle in [EnginePhase::Stopped, EnginePhase::NotInstalled, EnginePhase::Failed, EnginePhase::NeedsUpdate] {
            assert!(!engine_owns_network(idle), "{idle:?} must not touch a foreign proxy");
        }
    }

    #[test]
    fn lan_ipv4_keeps_only_private_v4() {
        assert_eq!(lan_ipv4("192.168.31.20".parse().unwrap()), Some("192.168.31.20".into()));
        assert_eq!(lan_ipv4("10.8.0.2".parse().unwrap()), Some("10.8.0.2".into()));
        assert_eq!(lan_ipv4("198.18.0.1".parse().unwrap()), None);
        assert_eq!(lan_ipv4("8.8.8.8".parse().unwrap()), None);
        assert_eq!(lan_ipv4("fe80::1".parse().unwrap()), None);
    }
}
