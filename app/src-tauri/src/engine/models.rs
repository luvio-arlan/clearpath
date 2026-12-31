use super::protocol::{CorePhase, CoreStatus, VersionInfo};
use serde::Serialize;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum EnginePhase {
    Unsupported,
    NotInstalled,
    NeedsUpdate,
    Installing,
    Stopped,
    Starting,
    Running,
    Recovering,
    Failed,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    pub phase: EnginePhase,
    pub mode: String,
    pub tun_enabled: bool,
    pub dns_pending: bool,
    pub system_proxy: bool,
    pub system_proxy_requested: bool,
    pub tun_requested: bool,
    pub mixed_port: u16,
    pub compose_mode: String,
    pub helper_version: Option<String>,
    pub update_available: bool,
    pub restarts: u32,
    pub last_error: Option<String>,
    pub started_at_ms: Option<i64>,
    pub profile_id: Option<String>,
    pub profile_name: Option<String>,
}

impl Default for EngineStatus {
    fn default() -> Self {
        Self {
            phase: if cfg!(any(target_os = "macos", windows)) { EnginePhase::NotInstalled } else { EnginePhase::Unsupported },
            mode: "rule".into(),
            tun_enabled: true,
            dns_pending: false,
            system_proxy: false,
            system_proxy_requested: false,
            tun_requested: true,
            mixed_port: 7897,
            compose_mode: "merge".into(),
            helper_version: None,
            update_available: false,
            restarts: 0,
            last_error: None,
            started_at_ms: None,
            profile_id: None,
            profile_name: None,
        }
    }
}

impl EngineStatus {
    pub fn temporary_tun(&self) -> bool {
        self.phase == EnginePhase::Running && self.tun_enabled && !self.tun_requested
    }
}

impl EnginePhase {
    pub fn is_transient(self) -> bool {
        matches!(self, Self::Installing | Self::Starting | Self::Recovering)
    }
    pub fn has_core(self) -> bool {
        matches!(self, Self::Starting | Self::Running | Self::Recovering)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Observation {
    Unsupported,
    HelperMissing,
    ProtocolMismatch,
    Core { version: VersionInfo, core: Box<CoreStatus>, proxy: Result<bool, String> },
}

#[derive(Debug, Clone, Copy)]
pub struct AppBuild<'a> {
    pub version: &'a str,
    pub helper_build: &'a str,
}

// 指纹双方都有时只看指纹：版本号随每次发版变化，但 helper 与内核未变就无需再要管理员密码。
pub fn helper_outdated(v: &VersionInfo, app: AppBuild<'_>) -> bool {
    if !v.build.is_empty() && !app.helper_build.is_empty() {
        v.build != app.helper_build
    } else {
        v.helper != app.version
    }
}

pub fn derive(prev: &EngineStatus, obs: &Observation, in_flight: Option<EnginePhase>, app: AppBuild<'_>) -> EngineStatus {
    let mut next = EngineStatus {
        mode: prev.mode.clone(),
        tun_enabled: prev.tun_requested,
        system_proxy: prev.system_proxy_requested,
        tun_requested: prev.tun_requested,
        system_proxy_requested: prev.system_proxy_requested,
        mixed_port: prev.mixed_port,
        compose_mode: prev.compose_mode.clone(),
        profile_id: prev.profile_id.clone(),
        profile_name: prev.profile_name.clone(),
        ..EngineStatus::default()
    };
    match obs {
        Observation::Unsupported => next.phase = EnginePhase::Unsupported,
        Observation::HelperMissing => next.phase = EnginePhase::NotInstalled,
        Observation::ProtocolMismatch => next.phase = EnginePhase::NeedsUpdate,
        Observation::Core { version, core, proxy } => {
            next.phase = match core.phase {
                CorePhase::Stopped => EnginePhase::Stopped,
                CorePhase::Starting => EnginePhase::Starting,
                CorePhase::Running => EnginePhase::Running,
                CorePhase::Recovering => EnginePhase::Recovering,
                CorePhase::Failed => EnginePhase::Failed,
            };
            next.helper_version = Some(version.helper.clone());
            next.update_available = helper_outdated(version, app);
            next.restarts = core.restarts;
            next.dns_pending = core.dns_pending;
            if next.phase.has_core() {
                next.tun_enabled = core.tun;
                next.system_proxy = matches!(proxy, Ok(true));
            }
            next.last_error = if next.phase != EnginePhase::Running {
                core.last_error.clone()
            } else if let Err(e) = proxy {
                Some(format!("无法确认系统代理状态：{e}"))
            } else if next.system_proxy_requested && !next.system_proxy {
                Some("系统代理未指向当前内核，请检查系统设置后重试".into())
            } else {
                None
            };
            next.started_at_ms = core.started_at_ms.filter(|_| next.phase == EnginePhase::Running);
        }
    }
    if let Some(op) = in_flight {
        if next.phase != EnginePhase::Unsupported {
            next.phase = op;
            next.last_error = None;
        }
    }
    next
}

pub fn transition_note(prev: &EngineStatus, next: &EngineStatus) -> Option<String> {
    if prev.phase == next.phase && prev.restarts == next.restarts {
        return None;
    }
    let mut note = format!("engine {:?} -> {:?} (restarts {})", prev.phase, next.phase, next.restarts);
    if let Some(err) = next.last_error.as_deref().filter(|e| prev.last_error.as_deref() != Some(e)) {
        note.push_str(": ");
        note.push_str(err);
    }
    Some(note)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(version: &str) -> AppBuild<'_> {
        AppBuild { version, helper_build: "" }
    }

    fn core(phase: CorePhase) -> Observation {
        Observation::Core {
            proxy: Ok(false),
            version: VersionInfo { protocol: 1, helper: "1.6.3".into(), ..VersionInfo::default() },
            core: Box::new(CoreStatus {
                phase,
                restarts: 2,
                tun: true,
                last_error: Some("boom".into()),
                started_at_ms: Some(42),
                ..CoreStatus::default()
            }),
        }
    }

    #[test]
    fn maps_helper_observations_to_phases_and_keeps_app_owned_fields() {
        let prev = EngineStatus { mode: "global".into(), profile_name: Some("家宽".into()), ..EngineStatus::default() };
        let running = derive(&prev, &core(CorePhase::Running), None, v("1.6.3"));
        assert_eq!(running.phase, EnginePhase::Running);
        assert_eq!((running.mode.as_str(), running.profile_name.as_deref()), ("global", Some("家宽")));
        assert_eq!((running.last_error, running.started_at_ms, running.update_available), (None, Some(42), false));

        let rec = derive(&prev, &core(CorePhase::Recovering), None, v("1.7.0"));
        assert_eq!((rec.phase, rec.restarts, rec.last_error.as_deref()), (EnginePhase::Recovering, 2, Some("boom")));
        assert!(rec.update_available && rec.started_at_ms.is_none());

        assert_eq!(derive(&prev, &Observation::HelperMissing, None, v("x")).phase, EnginePhase::NotInstalled);
        assert_eq!(derive(&prev, &Observation::ProtocolMismatch, None, v("x")).phase, EnginePhase::NeedsUpdate);
    }

    #[test]
    fn pending_dns_does_not_turn_a_running_core_into_a_failed_start() {
        let prev = EngineStatus::default();
        for phase in [CorePhase::Running, CorePhase::Stopped] {
            let mut obs = core(phase);
            if let Observation::Core { core, .. } = &mut obs {
                core.dns_pending = true;
            }
            let next = derive(&prev, &obs, None, v("1.6.3"));
            assert!(next.dns_pending);
            if phase == CorePhase::Running {
                assert_eq!(next.phase, EnginePhase::Running);
                assert_eq!(next.last_error, None);
            }
            assert!(!derive(&next, &core(phase), None, v("1.6.3")).dns_pending);
        }
    }

    #[test]
    fn proxy_requested_does_not_imply_proxy_active() {
        let prev = EngineStatus { system_proxy_requested: true, ..EngineStatus::default() };
        let mut obs = core(CorePhase::Running);
        let next = derive(&prev, &obs, None, v("1.6.3"));
        assert!(!next.system_proxy && next.last_error.is_some());
        if let Observation::Core { proxy, .. } = &mut obs {
            *proxy = Ok(true);
        }
        let next = derive(&next, &obs, None, v("1.6.3"));
        assert!(next.system_proxy && next.last_error.is_none());
    }

    #[test]
    fn fingerprint_beats_version_so_unchanged_helpers_skip_the_password_prompt() {
        let info = |helper: &str, build: &str| VersionInfo { helper: helper.into(), build: build.into(), ..VersionInfo::default() };
        let app = AppBuild { version: "2.4.0", helper_build: "abc" };
        assert!(!helper_outdated(&info("2.3.3", "abc"), app));
        assert!(helper_outdated(&info("2.4.0", "def"), app));
        assert!(helper_outdated(&info("2.3.3", ""), app), "legacy helpers fall back to version");
        assert!(!helper_outdated(&info("2.4.0", ""), app));
        assert!(!helper_outdated(&info("2.4.0", "zzz"), AppBuild { version: "2.4.0", helper_build: "" }));
    }

    #[test]
    fn in_flight_operations_override_but_never_unsupported() {
        let prev = EngineStatus::default();
        let starting = derive(&prev, &core(CorePhase::Failed), Some(EnginePhase::Starting), v("1.6.3"));
        assert_eq!((starting.phase, starting.last_error), (EnginePhase::Starting, None));
        let installing = derive(&prev, &Observation::HelperMissing, Some(EnginePhase::Installing), v("1.6.3"));
        assert_eq!(installing.phase, EnginePhase::Installing);
        assert_eq!(derive(&prev, &Observation::Unsupported, Some(EnginePhase::Starting), v("1")).phase, EnginePhase::Unsupported);
        assert!(EnginePhase::Recovering.is_transient() && !EnginePhase::Running.is_transient());
        assert!(EnginePhase::Running.has_core() && !EnginePhase::Failed.has_core());
    }

    #[test]
    fn phase_changes_and_restarts_are_logged_once() {
        let stopped = EngineStatus { phase: EnginePhase::Stopped, ..EngineStatus::default() };
        let running = EngineStatus { phase: EnginePhase::Running, ..EngineStatus::default() };
        assert_eq!(transition_note(&stopped, &stopped), None);
        assert_eq!(transition_note(&stopped, &running).as_deref(), Some("engine Stopped -> Running (restarts 0)"));
        let crashed = EngineStatus { phase: EnginePhase::Recovering, restarts: 1, last_error: Some("exit 137".into()), ..running.clone() };
        assert_eq!(transition_note(&running, &crashed).as_deref(), Some("engine Running -> Recovering (restarts 1): exit 137"));
    }
}
