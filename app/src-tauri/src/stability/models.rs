use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeState {
    #[default]
    Online,
    Degraded,
    Offline,
}

impl NodeState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Online => "online",
            Self::Degraded => "degraded",
            Self::Offline => "offline",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum IncidentKind {
    Offline,
    Degraded,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IncidentStatus {
    Ongoing,
    Resolved,
    InterruptedByExit,
    InterruptedBySleep,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StabilityRollupBucket {
    pub ts: i64,
    #[serde(default)]
    pub online_secs: u32,
    #[serde(default)]
    pub degraded_secs: u32,
    #[serde(default)]
    pub offline_secs: u32,
    #[serde(default)]
    pub samples: u32,
    #[serde(default)]
    pub rtt_sum_ms: f64,
    #[serde(default)]
    pub rtt_count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub p95_rtt_ms: Option<f64>,
    #[serde(default)]
    pub loss_samples: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rtt_method: Option<String>,
    #[serde(default)]
    pub outage_count: u16,
}

impl StabilityRollupBucket {
    pub fn observed_secs(&self) -> u32 {
        self.online_secs
            .saturating_add(self.degraded_secs)
            .saturating_add(self.offline_secs)
    }

    pub fn avg_rtt_ms(&self) -> Option<f64> {
        (self.rtt_count > 0)
            .then(|| ((self.rtt_sum_ms / f64::from(self.rtt_count)) * 10.0).round() / 10.0)
    }

    pub fn loss_pct(&self) -> f64 {
        if self.samples == 0 {
            return 0.0;
        }
        ((f64::from(self.loss_samples) / f64::from(self.samples)) * 100.0 * 10.0)
            .round()
            .clamp(0.0, 1000.0)
            / 10.0
    }

    pub fn merge(&mut self, other: &Self) {
        self.online_secs = self.online_secs.saturating_add(other.online_secs);
        self.degraded_secs = self.degraded_secs.saturating_add(other.degraded_secs);
        self.offline_secs = self.offline_secs.saturating_add(other.offline_secs);
        self.samples = self.samples.saturating_add(other.samples);
        self.rtt_sum_ms += other.rtt_sum_ms;
        self.rtt_count = self.rtt_count.saturating_add(other.rtt_count);
        self.p95_rtt_ms = match (self.p95_rtt_ms, other.p95_rtt_ms) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (a, b) => a.or(b),
        };
        self.loss_samples = self.loss_samples.saturating_add(other.loss_samples);
        if other.rtt_method.is_some() {
            self.rtt_method = other.rtt_method.clone();
        }
        self.outage_count = self.outage_count.saturating_add(other.outage_count);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StabilityIncident {
    pub id: String,
    pub kind: IncidentKind,
    pub started_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<i64>,
    pub duration_ms: u64,
    #[serde(default)]
    pub sleep_excluded_ms: u64,
    pub status: IncidentStatus,
    pub reason_code: String,
    pub reason_summary: String,
    pub failed_probes: u32,
    #[serde(default)]
    pub log_snippets: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedNodeStability {
    #[serde(default)]
    pub hourly: Vec<StabilityRollupBucket>,
    #[serde(default)]
    pub daily: Vec<StabilityRollupBucket>,
    #[serde(default)]
    pub incidents: Vec<StabilityIncident>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open_incident: Option<StabilityIncident>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_heartbeat_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_state: Option<NodeState>,
}

pub type PersistedStabilityMap = HashMap<String, PersistedNodeStability>;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StabilitySummary {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uptime_pct: Option<f64>,
    pub outage_count: u32,
    pub degraded_count: u32,
    pub total_offline_ms: u64,
    pub total_degraded_ms: u64,
    pub longest_online_ms: u64,
    pub observed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StabilitySlot {
    pub start_ts: i64,
    pub end_ts: i64,
    pub observed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<NodeState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uptime_pct: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avg_rtt_ms: Option<f64>,
    pub outage_count: u32,
    pub offline_ms: u64,
    pub degraded_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StabilityCurvePoint {
    pub ts: i64,
    pub observed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<NodeState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avg_rtt_ms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub p95_rtt_ms: Option<f64>,
    pub loss_pct: f64,
    pub outage_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StabilityReport {
    pub node_id: String,
    pub range: String,
    pub generated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub observed_since: Option<i64>,
    pub current_state: NodeState,
    pub summary: StabilitySummary,
    pub status_bars: Vec<StabilitySlot>,
    pub curve: Vec<StabilityCurvePoint>,
    pub incidents: Vec<StabilityIncident>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StabilityUpdateEvent {
    pub node_id: String,
    pub current_state: NodeState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ongoing_incident: Option<StabilityIncident>,
    pub updated_at: i64,
}
