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
    reload_gen: AtomicU64,
    auto_update_tried: AtomicBool,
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
                mixed_port: cfg.mixed_port,
                compose_mode: cfg.compose_mode.clone(),
                profile_id,
                ..EngineStatus::default()
            }),
            last_obs: RwLock::new(None),
            in_flight: RwLock::new(None),
            version: RwLock::new(None),
            reload_gen: AtomicU64::new(0),
            auto_update_tried: AtomicBool::new(false),
            op_lock: Mutex::new(()),
            wake: Notify::new(),
        }
    }

    pub fn bump_reload_gen(&self) -> u64 {
        self.reload_gen.fetch_add(1, Ordering::AcqRel) + 1
    }

    pub fn claim_auto_update(&self) -> bool {
        !self.auto_update_tried.swap(true, Ordering::AcqRel)
    }

    fn wants_auto_update(&self, status: &EngineStatus) -> bool {
        (status.update_available || status.phase == EnginePhase::NeedsUpdate)
            && !status.phase.is_transient()
            && !self.auto_update_tried.load(Ordering::Acquire)
    }

    pub fn current_reload_gen(&self) -> u64 {
        self.reload_gen.load(Ordering::Acquire)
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
            Ok(resp) => Some(Observation::Core { version, core: resp.status.unwrap_or_default() }),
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
        crate::mihomo::set_managed_controller(managed);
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
                && s.tun_enabled == cfg.tun_enable
                && s.system_proxy == cfg.system_proxy
                && s.mixed_port == cfg.mixed_port
                && s.compose_mode == cfg.compose_mode
            {
                None
            } else {
                s.mode = cfg.mode.clone();
                s.tun_enabled = cfg.tun_enable;
                s.system_proxy = cfg.system_proxy;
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
        loop {
            let status = cockpit.engine.refresh(&app).await;
            if status.phase == EnginePhase::Unsupported {
                break;
            }
            if cockpit.engine.wants_auto_update(&status) {
                tauri::async_runtime::spawn(super::commands::auto_update(app.clone(), Arc::clone(&cockpit)));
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
