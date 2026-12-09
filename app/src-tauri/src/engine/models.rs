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
    pub system_proxy: bool,
    pub mixed_port: u16,
    pub compose_mode: String,
    pub helper_version: Option<String>,
    /// Soft hint: the installed service predates this app build but still speaks its protocol.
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
            system_proxy: false,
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

impl EnginePhase {
    /// Phases worth polling fast: something is about to change without user input.
    pub fn is_transient(self) -> bool {
        matches!(self, Self::Installing | Self::Starting | Self::Recovering)
    }
    /// The managed core owns a live controller the dashboard should prefer.
    pub fn has_core(self) -> bool {
        matches!(self, Self::Starting | Self::Running | Self::Recovering)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Observation {
    Unsupported,
    HelperMissing,
    ProtocolMismatch,
    Core { version: VersionInfo, core: CoreStatus },
}

/// Pure state derivation: helper observation + app-side in-flight operation → visible status.
/// Profile/mode are app-owned and always carried over from `prev`.
pub fn derive(prev: &EngineStatus, obs: &Observation, in_flight: Option<EnginePhase>, app_version: &str) -> EngineStatus {
    let mut next = EngineStatus {
        mode: prev.mode.clone(),
        tun_enabled: prev.tun_enabled,
        system_proxy: prev.system_proxy,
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
        Observation::Core { version, core } => {
            next.phase = match core.phase {
                CorePhase::Stopped => EnginePhase::Stopped,
                CorePhase::Starting => EnginePhase::Starting,
                CorePhase::Running => EnginePhase::Running,
                CorePhase::Recovering => EnginePhase::Recovering,
                CorePhase::Failed => EnginePhase::Failed,
            };
            next.helper_version = Some(version.helper.clone());
            next.update_available = version.helper != app_version;
            next.restarts = core.restarts;
            next.last_error = core.last_error.clone().filter(|_| next.phase != EnginePhase::Running);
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

/// One app-log line per phase change, so "it broke at 14:02" can be matched to a core restart.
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

    fn core(phase: CorePhase) -> Observation {
        Observation::Core {
            version: VersionInfo { protocol: 1, helper: "1.6.3".into(), core_sha256: String::new() },
            core: CoreStatus {
                phase,
                restarts: 2,
                last_error: Some("boom".into()),
                started_at_ms: Some(42),
                ..CoreStatus::default()
            },
        }
    }

    #[test]
    fn maps_helper_observations_to_phases_and_keeps_app_owned_fields() {
        let prev = EngineStatus { mode: "global".into(), profile_name: Some("家宽".into()), ..EngineStatus::default() };
        let running = derive(&prev, &core(CorePhase::Running), None, "1.6.3");
        assert_eq!(running.phase, EnginePhase::Running);
        assert_eq!((running.mode.as_str(), running.profile_name.as_deref()), ("global", Some("家宽")));
        assert_eq!((running.last_error, running.started_at_ms, running.update_available), (None, Some(42), false));

        let rec = derive(&prev, &core(CorePhase::Recovering), None, "1.7.0");
        assert_eq!((rec.phase, rec.restarts, rec.last_error.as_deref()), (EnginePhase::Recovering, 2, Some("boom")));
        assert!(rec.update_available && rec.started_at_ms.is_none());

        assert_eq!(derive(&prev, &Observation::HelperMissing, None, "x").phase, EnginePhase::NotInstalled);
        assert_eq!(derive(&prev, &Observation::ProtocolMismatch, None, "x").phase, EnginePhase::NeedsUpdate);
    }

    #[test]
    fn in_flight_operations_override_but_never_unsupported() {
        let prev = EngineStatus::default();
        let starting = derive(&prev, &core(CorePhase::Failed), Some(EnginePhase::Starting), "1.6.3");
        assert_eq!((starting.phase, starting.last_error), (EnginePhase::Starting, None));
        let installing = derive(&prev, &Observation::HelperMissing, Some(EnginePhase::Installing), "1.6.3");
        assert_eq!(installing.phase, EnginePhase::Installing);
        assert_eq!(derive(&prev, &Observation::Unsupported, Some(EnginePhase::Starting), "1").phase, EnginePhase::Unsupported);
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
