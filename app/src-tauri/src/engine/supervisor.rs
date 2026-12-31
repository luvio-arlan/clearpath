use super::helper_client::{self, ClientError};
use super::models::{derive, AppBuild, EnginePhase, EngineStatus, Observation};
use super::protocol::{Command, VersionInfo};
use crate::state::{self, CockpitState};
use crate::subscription::models::CustomConfig;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::AppHandle;
use tokio::sync::{Mutex, Notify, RwLock};

pub const STATE_EVENT: &str = "engine://state";
const APP_BUILD: AppBuild<'static> =
    AppBuild { version: env!("CARGO_PKG_VERSION"), helper_build: env!("CLEARPATH_HELPER_BUILD") };

pub struct Engine {
    status: RwLock<EngineStatus>,
    last_obs: RwLock<Option<Observation>>,
    in_flight: RwLock<Option<EnginePhase>>,
    version: RwLock<Option<VersionInfo>>,
    auto_update_tried: AtomicBool,
    net_epoch: AtomicU64,
    pub op_lock: Mutex<()>,
    pub wake: Notify,
}

impl Engine {
    pub fn new(cfg: &CustomConfig, profile_id: Option<String>) -> Self {
        Self {
            status: RwLock::new(EngineStatus {
                mode: cfg.mode.clone(),
                tun_enabled: cfg.tun_enable,
                system_proxy: cfg.system_proxy,
                system_proxy_requested: cfg.system_proxy,
                tun_requested: cfg.tun_enable,
                mixed_port: cfg.mixed_port,
                compose_mode: cfg.compose_mode.clone(),
                profile_id,
                ..EngineStatus::default()
            }),
            last_obs: RwLock::new(None),
            in_flight: RwLock::new(None),
            version: RwLock::new(None),
            auto_update_tried: AtomicBool::new(false),
            net_epoch: AtomicU64::new(0),
            op_lock: Mutex::new(()),
            wake: Notify::new(),
        }
    }

    /// 出站路径换代计数：引擎阶段变化、换线、重载、唤醒都会递增；跨代的探测结果一律作废。
    pub fn net_epoch(&self) -> u64 {
        self.net_epoch.load(Ordering::Acquire)
    }

    pub fn bump_net_epoch(&self) {
        crate::mihomo::invalidate_slow_shield();
        self.net_epoch.fetch_add(1, Ordering::AcqRel);
    }

    pub async fn wait_settled(&self, limit: Duration) {
        let deadline = tokio::time::Instant::now() + limit;
        while self.snapshot().await.phase.is_transient() && tokio::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
    }

    pub fn claim_auto_update(&self) -> bool {
        !self.auto_update_tried.swap(true, Ordering::AcqRel)
    }

    fn wants_auto_update(&self, status: &EngineStatus) -> bool {
        (status.update_available || status.phase == EnginePhase::NeedsUpdate)
            && !status.phase.is_transient()
            && !self.auto_update_tried.load(Ordering::Acquire)
    }

    pub async fn snapshot(&self) -> EngineStatus {
        self.status.read().await.clone()
    }

    async fn observe(&self) -> Option<Observation> {
        if !cfg!(any(target_os = "macos", windows)) {
            return Some(Observation::Unsupported);
        }
        let cached = self.version.read().await.clone();
        let version = match cached {
            Some(v) => v,
            None => match helper_client::request(Command::Version).await {
                Ok(resp) => {
                    let v = resp.version.unwrap_or_default();
                    *self.version.write().await = Some(v.clone());
                    v
                }
                Err(e) => return self.on_error(e).await,
            },
        };
        match helper_client::request(Command::Status).await {
            Ok(resp) => {
                let core = resp.status.unwrap_or_default();
                let proxy = if core.phase == super::protocol::CorePhase::Running {
                    crate::platform::sys_proxy::active(self.snapshot().await.mixed_port).await
                } else {
                    Ok(false)
                };
                Some(Observation::Core { version, core: Box::new(core), proxy })
            }
            Err(e) => self.on_error(e).await,
        }
    }

    async fn on_error(&self, e: ClientError) -> Option<Observation> {
        match e {
            ClientError::Unavailable => {
                *self.version.write().await = None;
                Some(Observation::HelperMissing)
            }
            ClientError::ProtocolMismatch => {
                *self.version.write().await = None;
                Some(Observation::ProtocolMismatch)
            }
            ClientError::Failed(_) => None,
        }
    }

    async fn publish(&self, app: &AppHandle) -> EngineStatus {
        let obs = self.last_obs.read().await.clone();
        let in_flight = *self.in_flight.read().await;
        let mut guard = self.status.write().await;
        let next = match &obs {
            Some(o) => derive(&guard, o, in_flight, APP_BUILD),
            None => guard.clone(),
        };
        let managed = match &obs {
            Some(Observation::Core { core, .. }) if next.phase.has_core() => core.controller.clone().zip(core.secret.clone()),
            _ => None,
        };
        let fake_ip = match &obs {
            Some(Observation::Core { core, .. }) if core.phase == super::protocol::CorePhase::Running => core.fake_ip_enabled,
            _ => None,
        };
        crate::mihomo::set_managed_controller(managed, fake_ip);
        if guard.phase != next.phase {
            self.bump_net_epoch();
        }
        if *guard != next {
            if let Some(note) = super::models::transition_note(&guard, &next) {
                crate::storage::log::record("info", &note);
            }
            *guard = next.clone();
            drop(guard);
            state::emit_to_visible_windows(app, STATE_EVENT, &next);
        }
        next
    }

    pub async fn refresh(&self, app: &AppHandle) -> EngineStatus {
        if let Some(obs) = self.observe().await {
            *self.last_obs.write().await = Some(obs);
        }
        let status = self.publish(app).await;
        if status.phase == EnginePhase::Running {
            if let Some(live_mode) = crate::mihomo::live_mode().await {
                if live_mode != status.mode {
                    self.set_mode(app, &live_mode).await;
                    return self.snapshot().await;
                }
            }
        }
        status
    }

    pub async fn set_in_flight(&self, app: &AppHandle, phase: Option<EnginePhase>) {
        *self.in_flight.write().await = phase;
        if phase.is_none() {
            *self.version.write().await = None;
            if let Some(obs) = self.observe().await {
                *self.last_obs.write().await = Some(obs);
            }
        }
        self.publish(app).await;
    }

    pub async fn set_profile(&self, app: &AppHandle, id: Option<String>, name: Option<String>) {
        let changed = {
            let mut s = self.status.write().await;
            if s.profile_id == id && s.profile_name == name {
                None
            } else {
                s.profile_id = id;
                s.profile_name = name;
                Some(s.clone())
            }
        };
        if let Some(next) = changed {
            state::emit_to_visible_windows(app, STATE_EVENT, &next);
        }
    }

    pub async fn set_mode(&self, app: &AppHandle, mode: &str) {
        let changed = {
            let mut s = self.status.write().await;
            if s.mode == mode {
                None
            } else {
                s.mode = mode.to_string();
                Some(s.clone())
            }
        };
        if let Some(next) = changed {
            state::emit_to_visible_windows(app, STATE_EVENT, &next);
        }
    }

    pub async fn sync_config(&self, app: &AppHandle, cfg: &CustomConfig) {
        let changed = {
            let mut s = self.status.write().await;
            if s.mode == cfg.mode
                && s.tun_requested == cfg.tun_enable
                && s.system_proxy_requested == cfg.system_proxy
                && s.mixed_port == cfg.mixed_port
                && s.compose_mode == cfg.compose_mode
            {
                None
            } else {
                s.mode = cfg.mode.clone();
                s.tun_requested = cfg.tun_enable;
                s.system_proxy_requested = cfg.system_proxy;
                if !s.phase.has_core() {
                    s.tun_enabled = cfg.tun_enable;
                    s.system_proxy = cfg.system_proxy;
                } else if cfg.mixed_port != s.mixed_port {
                    s.system_proxy = false;
                }
                s.mixed_port = cfg.mixed_port;
                s.compose_mode = cfg.compose_mode.clone();
                Some(s.clone())
            }
        };
        if let Some(next) = changed {
            state::emit_to_visible_windows(app, STATE_EVENT, &next);
        }
    }
}

pub fn spawn(app: AppHandle, cockpit: Arc<CockpitState>) {
    tauri::async_runtime::spawn(async move {
        let remembered = cockpit.engine.snapshot().await.profile_id;
        if let Some(id) = remembered {
            let name = tokio::task::spawn_blocking(move || {
                crate::storage::load_subscriptions_meta().into_iter().find(|m| m.id == id).map(|m| (m.id, m.name))
            })
            .await
            .ok()
            .flatten();
            let (id, name) = name.map_or((None, None), |(i, n)| (Some(i), Some(n)));
            cockpit.engine.set_profile(&app, id, name).await;
        }
        let mut synced = false;
        loop {
            let status = cockpit.engine.refresh(&app).await;
            if status.phase == EnginePhase::Unsupported {
                break;
            }
            if cockpit.engine.wants_auto_update(&status) {
                synced = true;
                tauri::async_runtime::spawn(super::commands::auto_update(app.clone(), Arc::clone(&cockpit)));
            } else if !synced && !status.phase.is_transient() {
                synced = true;
                // 应用升级而网络服务未变时内核仍跑旧配置（如旧 DNS），启动时热重载一次与新版合成器对齐。
                if status.phase == EnginePhase::Running {
                    let (app, cockpit) = (app.clone(), Arc::clone(&cockpit));
                    tauri::async_runtime::spawn(async move {
                        if let Err(e) = super::commands::reload_if_running(&app, &cockpit).await {
                            crate::storage::log::record("warn", &format!("startup config sync failed: {e}"));
                        }
                    });
                }
            }
            let secs = if status.phase.is_transient() {
                1
            } else if state::any_window_visible(&app) {
                5
            } else {
                30
            };
            tokio::select! {
                () = tokio::time::sleep(Duration::from_secs(secs)) => {}
                () = cockpit.engine.wake.notified() => {}
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn epoch_only_moves_forward_and_settled_engine_does_not_wait() {
        let engine = Engine::new(&CustomConfig::default(), None);
        let before = engine.net_epoch();
        engine.bump_net_epoch();
        assert_eq!(engine.net_epoch(), before + 1);
        let t = std::time::Instant::now();
        engine.wait_settled(Duration::from_secs(5)).await;
        assert!(t.elapsed() < Duration::from_millis(100), "非过渡阶段不得阻塞探测");
        *engine.status.write().await = EngineStatus { phase: EnginePhase::Installing, ..EngineStatus::default() };
        let t = std::time::Instant::now();
        engine.wait_settled(Duration::from_millis(500)).await;
        assert!(t.elapsed() >= Duration::from_millis(400), "安装 / 启动中应等内核稳定再探测");
    }
}
