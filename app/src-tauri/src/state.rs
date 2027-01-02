use crate::carrier_probe::CarrierHistoryStore;
use crate::metrics::HistoryStore;
use crate::models::{
    AiProbeResult, AppSettings, AuditReport, CachedDiagnostics, CarrierQualitySnapshot,
    IpCareNodeState, LeakCheckResult, LocalWifiReport, NodeConfig, TelemetrySnapshot,
};
use crate::stability::StabilityStore;
use crate::storage;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Instant;
use tauri::AppHandle;
use tokio::sync::{Mutex as AsyncMutex, Notify, RwLock};

pub const WINDOW_LABELS: [&str; 2] = ["main", "popover"];

pub async fn active_ip_care_target<'a>(
    active: &'a RwLock<Option<String>>,
    node_id: &str,
) -> Option<tokio::sync::RwLockReadGuard<'a, Option<String>>> {
    let guard = active.read().await;
    (guard.as_deref() == Some(node_id)).then_some(guard)
}

pub struct CockpitState {
    pub nodes: RwLock<Vec<NodeConfig>>,
    pub node_change_lock: AsyncMutex<()>,
    pub active_node_id: RwLock<Option<String>>,
    pub settings: RwLock<AppSettings>,
    pub history: RwLock<HistoryStore>,
    pub stability: RwLock<StabilityStore>,
    pub carrier_history: RwLock<CarrierHistoryStore>,
    pub audit_reports: RwLock<HashMap<String, AuditReport>>,
    pub ip_care_store: RwLock<HashMap<String, IpCareNodeState>>,
    pub latest_snapshot: RwLock<Option<TelemetrySnapshot>>,
    pub latest_leak: RwLock<Option<LeakCheckResult>>,
    pub latest_ai_probes: RwLock<Vec<AiProbeResult>>,
    pub latest_audit: RwLock<Option<AuditReport>>,
    pub latest_carrier_quality: RwLock<Option<CarrierQualitySnapshot>>,
    pub latest_wifi_report: RwLock<Option<LocalWifiReport>>,
    pub latest_ip_care: RwLock<Option<IpCareNodeState>>,
    pub latest_exit_profile: RwLock<Option<(u64, crate::exit_profile::ExitProfileSnapshot)>>,
    pub demo_tick: RwLock<u64>,
    pub poll_lock: AsyncMutex<()>,
    pub carrier_lock: AsyncMutex<()>,
    pub audit_lock: AsyncMutex<()>,
    pub auto_audited_nodes: AsyncMutex<HashSet<String>>,
    pub ip_care_lock: AsyncMutex<()>,
    pub wifi_diag_lock: AsyncMutex<()>,
    pub exit_profile_lock: AsyncMutex<()>,
    pub leak_lock: AsyncMutex<()>,
    pub last_auto_leak_at: RwLock<Option<Instant>>,
    pub poll_wake: Arc<Notify>,
    pub carrier_wake: Arc<Notify>,
    pub last_rtt_method: RwLock<HashMap<String, crate::local_probe::RttMethod>>,
    pub engine: crate::engine::Engine,
}

impl CockpitState {
    pub fn new() -> Self {
        let nodes = storage::load_nodes();
        let active = nodes.first().map(|n| &n.id).cloned();
        let mut settings = storage::load_settings();
        if nodes.is_empty() {
            settings.demo_mode = true;
        }
        let carrier_history = CarrierHistoryStore::load();
        let initial_carrier = if settings.demo_mode {
            None
        } else {
            active
                .as_deref()
                .and_then(|id| carrier_history.get_cached_snapshot(id))
        };
        let audit_reports = storage::load_audit_reports();
        let initial_audit = if settings.demo_mode {
            None
        } else {
            active.as_deref().and_then(|id| audit_reports.get(id).cloned())
        };
        let ip_care_store = storage::load_ip_care_store();
        let initial_ip_care = if settings.demo_mode {
            None
        } else {
            active.as_deref().and_then(|id| ip_care_store.get(id).cloned())
        };
        let custom_cfg = storage::load_custom_config();
        let engine = crate::engine::Engine::new(&custom_cfg, settings.engine_profile_id.clone());
        Self {
            nodes: RwLock::new(nodes),
            node_change_lock: AsyncMutex::new(()),
            active_node_id: RwLock::new(active),
            settings: RwLock::new(settings),
            history: RwLock::new(HistoryStore::load()),
            stability: RwLock::new(StabilityStore::load(crate::clock::now_ms())),
            carrier_history: RwLock::new(carrier_history),
            audit_reports: RwLock::new(audit_reports),
            ip_care_store: RwLock::new(ip_care_store),
            latest_snapshot: RwLock::new(None),
            latest_leak: RwLock::new(None),
            latest_ai_probes: RwLock::new(Vec::new()),
            latest_audit: RwLock::new(initial_audit),
            latest_carrier_quality: RwLock::new(initial_carrier),
            latest_wifi_report: RwLock::new(None),
            latest_ip_care: RwLock::new(initial_ip_care),
            latest_exit_profile: RwLock::new(None),
            demo_tick: RwLock::new(0),
            poll_lock: AsyncMutex::new(()),
            carrier_lock: AsyncMutex::new(()),
            audit_lock: AsyncMutex::new(()),
            auto_audited_nodes: AsyncMutex::new(HashSet::new()),
            ip_care_lock: AsyncMutex::new(()),
            wifi_diag_lock: AsyncMutex::new(()),
            exit_profile_lock: AsyncMutex::new(()),
            leak_lock: AsyncMutex::new(()),
            last_auto_leak_at: RwLock::new(None),
            poll_wake: Arc::new(Notify::new()),
            carrier_wake: Arc::new(Notify::new()),
            last_rtt_method: RwLock::new(HashMap::new()),
            engine,
        }
    }

    pub async fn get_cached_diagnostics(&self) -> CachedDiagnostics {
        let (ai_probes, leak_result, audit_report, carrier_quality, wifi_report, ip_care_state) =
            tokio::join!(
                self.latest_ai_probes.read(),
                self.latest_leak.read(),
                self.latest_audit.read(),
                self.latest_carrier_quality.read(),
                self.latest_wifi_report.read(),
                self.latest_ip_care.read()
            );
        CachedDiagnostics {
            ai_probes: ai_probes.clone(),
            leak_result: leak_result.clone(),
            audit_report: audit_report.clone(),
            carrier_quality: carrier_quality.clone(),
            wifi_report: wifi_report.clone(),
            ip_care_state: ip_care_state.clone(),
        }
    }

    pub fn wake_on_window_shown(&self) {
        self.poll_wake.notify_one();
        self.carrier_wake.notify_one();
    }

    pub(crate) async fn publish_snapshot(&self, app: &AppHandle, snapshot: TelemetrySnapshot) {
        let mut latest = self.latest_snapshot.write().await;
        emit_visible_snapshot(app, latest.insert(snapshot));
    }

    pub async fn push_snapshot_to_window(&self, app: &AppHandle, label: &str) {
        if let Some(snap) = self.latest_snapshot.read().await.as_ref() {
            if let Some(json) = crate::desktop::snapshot_json(label, snap) {
                emit_snapshot(app, label, json);
            }
        }
        let carrier = self.latest_carrier_quality.read().await.clone();
        if let Ok(json) = serde_json::to_string(&carrier) {
            crate::desktop::event(Some(label), "cockpit://carrier-quality-updated", json);
        }
    }
}

// Publish the base sample and any same-timestamp patches in cache order.
// There is no await or socket write here. Filter before queueing a panel event.
pub(crate) fn emit_visible_snapshot(app: &AppHandle, snapshot: &TelemetrySnapshot) {
    for label in visible_windows(app) {
        let payload = if label == "main" {
            crate::desktop::main_snapshot_json(snapshot)
        } else {
            crate::desktop::snapshot_json(label, snapshot)
        };
        if let Some(json) = payload {
            emit_snapshot(app, label, json);
        }
    }
}

fn emit_snapshot(_app: &AppHandle, label: &str, json: String) {
    crate::desktop::event(Some(label), "cockpit://telemetry", json);
}

fn visible_windows(_app: &AppHandle) -> impl Iterator<Item = &'static str> {
    let awake = !crate::platform::power::is_system_asleep() && !crate::platform::power::is_screen_asleep();
    WINDOW_LABELS.into_iter().filter(move |&label| awake && crate::desktop::visible(label))
}

pub fn emit_to_visible_windows<T: Serialize>(app: &AppHandle, event: &str, payload: &T) {
    for label in visible_windows(app) {
        if let Ok(json) = serde_json::to_string(payload) { crate::desktop::event(Some(label), event, json); }
    }
}

pub fn any_window_visible(app: &AppHandle) -> bool {
    visible_windows(app).next().is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn late_care_result_cannot_publish_across_switch_or_deletion() {
        let active = RwLock::new(Some("A".into()));
        let publication = active_ip_care_target(&active, "A").await.unwrap();
        assert!(active.try_write().is_err());
        drop(publication);
        *active.write().await = Some("B".into());
        assert!(active_ip_care_target(&active, "A").await.is_none());
        *active.write().await = None;
        assert!(active_ip_care_target(&active, "A").await.is_none());
    }
}
