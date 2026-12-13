pub mod models;
pub mod report;
pub mod standby;

use crate::local_probe::ProbeFailure;
use crate::models::{HistoryBucket, XuiStatus};
use crate::storage;
use crate::xui;
use models::*;
use std::collections::HashMap;
use std::time::{Duration, Instant};

pub const HOUR_MS: i64 = 3_600_000;
pub const DAY_MS: i64 = 86_400_000;
const MAX_HOURLY_HOURS: i64 = 90 * 24;
const MAX_DAILY_DAYS: usize = 5 * 365;
const MAX_INCIDENTS: usize = 500;
const MAX_LOG_SNIPPETS: usize = 5;
const ENTRY_STREAK: u32 = 2;
const RECOVERY_STREAK: u32 = 2;
const PANEL_DEGRADED_MIN_MS: i64 = 20_000;
const COALESCE_WINDOW_MS: i64 = 90_000;
const RESTART_STALE_MS: i64 = 120_000;
const FLUSH_INTERVAL: Duration = Duration::from_secs(300);

#[derive(Debug, Clone)]
pub struct StabilitySample {
    pub ts: i64,
    pub poll_interval_secs: u64,
    pub state: NodeState,
    pub rtt_ms: Option<f64>,
    pub rtt_method: Option<String>,
    pub reason_code: Option<String>,
    pub reason_summary: Option<String>,
    pub log_snippet: Option<String>,
    pub local_offline: bool,
}

#[derive(Debug, Default)]
struct NodeRuntime {
    pending_kind: Option<IncidentKind>,
    pending_since: i64,
    pending_streak: u32,
    pending_reason_code: String,
    pending_reason_summary: String,
    pending_logs: Vec<String>,
    pending_bucket_secs: Vec<(i64, u32)>,
    recovery_streak: u32,
    recovery_first_ts: Option<i64>,
    last_active_fault_ts: Option<i64>,
    frozen_at: Option<i64>,
    pending_sleep_excluded_ms: u64,
    local_offline_logged: bool,
}

impl NodeRuntime {
    fn clear_pending(&mut self) {
        self.pending_kind = None;
        self.pending_since = 0;
        self.pending_streak = 0;
        self.pending_reason_code.clear();
        self.pending_reason_summary.clear();
        self.pending_logs.clear();
        self.pending_bucket_secs.clear();
    }
}

pub struct SampleOutcome {
    pub effective_state: NodeState,
    pub state_changed: bool,
    pub update_event: Option<StabilityUpdateEvent>,
}

fn requires_sustained_degraded(kind: IncidentKind, code: &str) -> bool {
    kind == IncidentKind::Degraded && matches!(code, "ssh_tunnel_paused" | "panel_disconnected")
}

pub fn classify_sample(
    rtt_ms: Option<f64>,
    probe_failure: Option<ProbeFailure>,
    xui_status: &XuiStatus,
    xui_fail_streak: u32,
) -> (NodeState, Option<String>, Option<String>) {
    let monitored = xui::panel_is_monitored(xui_status);
    if rtt_ms.is_none() {
        if monitored && xui_status.connected {
            return (
                NodeState::Degraded,
                Some("probe_timeout_panel_online".into()),
                Some("链路探活超时但面板仍在线".into()),
            );
        }
        let (code, summary) = match probe_failure {
            Some(f) => (f.code(), f.summary()),
            None => ("all_ports_timeout", "全端口探测超时"),
        };
        return (NodeState::Offline, Some(code.into()), Some(summary.into()));
    }
    if monitored && !xui_status.connected && xui_fail_streak >= 2 {
        let (code, summary) = if xui_status.panel_transport == "paused" {
            ("ssh_tunnel_paused", "SSH 面板加密隧道断开")
        } else {
            ("panel_disconnected", "面板管理接口失联")
        };
        return (NodeState::Degraded, Some(code.into()), Some(summary.into()));
    }
    if monitored
        && xui_status.connected
        && !xui_status.xray_state.is_empty()
        && xui_status.xray_state != "running"
        && xui_status.xray_state != "unknown"
    {
        return (
            NodeState::Degraded,
            Some("xray_stopped".into()),
            Some(format!("核心服务状态异常（{}）", xui_status.xray_state)),
        );
    }
    (NodeState::Online, None, None)
}

pub fn build_log_snippet(
    ts: i64,
    state: NodeState,
    summary: Option<&str>,
    xui_error: Option<&str>,
) -> Option<String> {
    if state == NodeState::Online {
        return None;
    }
    let clock = crate::clock::from_ms(ts)
        .and_then(|dt| crate::clock::local(dt).format(time::macros::format_description!("[month]-[day] [hour]:[minute]:[second]")).ok())
        .unwrap_or_else(|| ts.to_string());
    let detail = match (summary, xui_error.filter(|s| !s.trim().is_empty())) {
        (Some(s), Some(e)) => format!("{s} · {e}"),
        (Some(s), None) => s.to_string(),
        (None, Some(e)) => e.to_string(),
        (None, None) => "节点探测无响应".to_string(),
    };
    let clean: String = storage::log::redact(&detail)
        .replace('\n', " ")
        .chars()
        .take(180)
        .collect();
    Some(format!("{clock} [{:?}] {clean}", state))
}

fn push_unique_snippet(target: &mut Vec<String>, snippet: Option<String>) {
    let Some(raw) = snippet.filter(|s| !s.trim().is_empty()) else {
        return;
    };
    let redacted = storage::log::redact(&raw);
    if target.last().is_some_and(|last| last == &redacted) {
        return;
    }
    if target.len() >= MAX_LOG_SNIPPETS {
        target.remove(0);
    }
    target.push(redacted);
}

fn push_incident_capped(list: &mut Vec<StabilityIncident>, inc: StabilityIncident) {
    list.push(inc);
    if list.len() > MAX_INCIDENTS {
        let excess = list.len() - MAX_INCIDENTS;
        list.drain(0..excess);
    }
}

fn upsert_bucket(list: &mut Vec<StabilityRollupBucket>, ts: i64) -> &mut StabilityRollupBucket {
    match list.binary_search_by_key(&ts, |b| b.ts) {
        Ok(idx) => &mut list[idx],
        Err(idx) => {
            list.insert(idx, StabilityRollupBucket { ts, ..Default::default() });
            &mut list[idx]
        }
    }
}

pub(crate) fn compact_node_buckets(node: &mut PersistedNodeStability, now_ms: i64) {
    let cutoff = (now_ms.div_euclid(HOUR_MS) - MAX_HOURLY_HOURS) * HOUR_MS;
    if node.hourly.first().is_none_or(|b| b.ts >= cutoff) {
        return;
    }
    let split = node.hourly.partition_point(|b| b.ts < cutoff);
    for old in node.hourly.drain(0..split) {
        let day_ts = old.ts.div_euclid(DAY_MS) * DAY_MS;
        upsert_bucket(&mut node.daily, day_ts).merge(&old);
    }
    if node.daily.len() > MAX_DAILY_DAYS {
        let excess = node.daily.len() - MAX_DAILY_DAYS;
        node.daily.drain(0..excess);
    }
}

pub struct StabilityStore {
    by_node: PersistedStabilityMap,
    runtime: HashMap<String, NodeRuntime>,
    dirty: bool,
    last_flush: Instant,
}

impl Default for StabilityStore {
    fn default() -> Self {
        Self::empty()
    }
}

impl StabilityStore {
    pub fn empty() -> Self {
        Self { by_node: HashMap::new(), runtime: HashMap::new(), dirty: false, last_flush: Instant::now() }
    }

    pub fn load(now_ms: i64) -> Self {
        Self::from_persisted(storage::load_stability_store(), now_ms)
    }

    pub fn from_persisted(map: PersistedStabilityMap, now_ms: i64) -> Self {
        let mut store = Self { by_node: map, ..Self::empty() };
        store.reconcile_after_restart(now_ms);
        store
    }

    pub fn reconcile_after_restart(&mut self, now_ms: i64) {
        for (node_id, node) in &mut self.by_node {
            compact_node_buckets(node, now_ms);
            let Some(mut inc) = node.open_incident.take() else {
                continue;
            };
            let last_hb = node.last_heartbeat_ms.unwrap_or(inc.started_at).max(inc.started_at);
            if now_ms.saturating_sub(last_hb) > RESTART_STALE_MS {
                inc.ended_at = Some(last_hb);
                inc.duration_ms = inc.duration_ms.max((last_hb.saturating_sub(inc.started_at) as u64).saturating_sub(inc.sleep_excluded_ms));
                inc.status = IncidentStatus::InterruptedByExit;
                push_unique_snippet(&mut inc.log_snippets, Some("应用退出或重启时仍处于异常状态，已截断至退出前最后观测时刻".into()));
                push_incident_capped(&mut node.incidents, inc);
                node.last_state = None;
                self.dirty = true;
            } else {
                self.runtime.entry(node_id.clone()).or_default().last_active_fault_ts = Some(last_hb);
                node.open_incident = Some(inc);
            }
        }
    }

    fn effective_state(node: &PersistedNodeStability) -> NodeState {
        match &node.open_incident {
            Some(inc) if inc.kind == IncidentKind::Offline => NodeState::Offline,
            Some(_) => NodeState::Degraded,
            None => NodeState::Online,
        }
    }

    pub fn on_system_resume(&mut self, sleep_start_ms: i64, wake_ms: i64) {
        let gap_ms = wake_ms.saturating_sub(sleep_start_ms).max(0) as u64;
        for (node_id, node) in &mut self.by_node {
            let rt = self.runtime.entry(node_id.clone()).or_default();
            rt.clear_pending();
            rt.recovery_streak = 0;
            rt.recovery_first_ts = None;
            if node.open_incident.is_some() {
                let freeze_ts = node.last_heartbeat_ms.map_or(sleep_start_ms, |hb| hb.min(sleep_start_ms));
                rt.frozen_at.get_or_insert(freeze_ts);
                rt.pending_sleep_excluded_ms = rt.pending_sleep_excluded_ms.saturating_add(gap_ms);
            }
            node.last_heartbeat_ms = Some(wake_ms);
        }
    }

    pub fn prepare_for_exit(&mut self, now_ms: i64) {
        for (node_id, node) in &mut self.by_node {
            if let Some(inc) = node.open_incident.as_mut() {
                if let Some(rt) = self.runtime.get_mut(node_id) {
                    if rt.pending_sleep_excluded_ms > 0 {
                        inc.sleep_excluded_ms = inc.sleep_excluded_ms.saturating_add(rt.pending_sleep_excluded_ms);
                        rt.pending_sleep_excluded_ms = 0;
                    }
                    if rt.frozen_at.is_none() {
                        if let Some(last_ts) = rt.last_active_fault_ts {
                            inc.duration_ms = inc.duration_ms.saturating_add(now_ms.saturating_sub(last_ts).clamp(0, 30_000) as u64);
                        }
                    }
                }
                node.last_heartbeat_ms = Some(now_ms);
                self.dirty = true;
            }
        }
    }

    pub fn record_sample(&mut self, node_id: &str, sample: StabilitySample) -> SampleOutcome {
        let node = self.by_node.entry(node_id.to_string()).or_default();
        let rt = self.runtime.entry(node_id.to_string()).or_default();

        if sample.local_offline {
            rt.clear_pending();
            if node.open_incident.is_some() {
                if let Some(hb) = node.last_heartbeat_ms {
                    rt.frozen_at.get_or_insert(hb);
                }
            }
            node.last_heartbeat_ms = Some(sample.ts);
            if !rt.local_offline_logged {
                rt.local_offline_logged = true;
                storage::log::record("info", "本机物理网络不可达，跳过本次节点断线计数");
            }
            return SampleOutcome { effective_state: Self::effective_state(node), state_changed: false, update_event: None };
        }
        rt.local_offline_logged = false;

        let poll_secs = sample.poll_interval_secs.clamp(1, 120);
        let max_delta_secs = (poll_secs + 15).min(180) as i64;
        let delta_secs: u32 = match node.last_heartbeat_ms {
            Some(prev) if sample.ts > prev => {
                let raw_ms = sample.ts - prev;
                if raw_ms > (poll_secs as i64) * 1000 + 30_000 {
                    poll_secs.min(30) as u32
                } else {
                    ((raw_ms + 500) / 1000).clamp(1, max_delta_secs) as u32
                }
            }
            _ => poll_secs.min(15) as u32,
        };
        node.last_heartbeat_ms = Some(sample.ts);

        let hour_ts = sample.ts.div_euclid(HOUR_MS) * HOUR_MS;
        let bucket = upsert_bucket(&mut node.hourly, hour_ts);
        bucket.samples = bucket.samples.saturating_add(1);
        if let Some(rtt) = sample.rtt_ms.filter(|v| v.is_finite() && *v > 0.0) {
            bucket.rtt_sum_ms += rtt;
            bucket.rtt_count = bucket.rtt_count.saturating_add(1);
            bucket.p95_rtt_ms = Some(bucket.p95_rtt_ms.map_or(rtt, |p| p.max(rtt)));
        } else { bucket.loss_samples = bucket.loss_samples.saturating_add(1); }
        if sample.rtt_method.is_some() {
            bucket.rtt_method = sample.rtt_method.clone();
        }
        self.dirty = true;

        let mut transitioned = false;
        let mut opened_offline_now = false;
        let delta_ms = u64::from(delta_secs) * 1000;

        match sample.state {
            NodeState::Online => {
                for (p_hour, p_secs) in rt.pending_bucket_secs.drain(..) {
                    let b = upsert_bucket(&mut node.hourly, p_hour);
                    b.online_secs = b.online_secs.saturating_add(p_secs);
                }
                let b = upsert_bucket(&mut node.hourly, hour_ts);
                b.online_secs = b.online_secs.saturating_add(delta_secs);
                rt.clear_pending();
                if node.open_incident.is_some() {
                    rt.recovery_streak += 1;
                    rt.recovery_first_ts.get_or_insert(sample.ts);
                    if rt.recovery_streak >= RECOVERY_STREAK {
                        if let Some(mut inc) = node.open_incident.take() {
                            let end_ts = rt.frozen_at.take().or(rt.recovery_first_ts).unwrap_or(sample.ts);
                            if rt.pending_sleep_excluded_ms > 0 {
                                inc.sleep_excluded_ms = inc.sleep_excluded_ms.saturating_add(rt.pending_sleep_excluded_ms);
                                push_unique_snippet(&mut inc.log_snippets, Some("休眠前异常，唤醒后已恢复（已排除休眠时段）".into()));
                                rt.pending_sleep_excluded_ms = 0;
                            }
                            inc.ended_at = Some(end_ts);
                            inc.status = IncidentStatus::Resolved;
                            if inc.duration_ms == 0 {
                                inc.duration_ms = end_ts.saturating_sub(inc.started_at).max(0) as u64;
                            }
                            push_incident_capped(&mut node.incidents, inc);
                            rt.recovery_streak = 0;
                            rt.recovery_first_ts = None;
                            rt.last_active_fault_ts = None;
                            transitioned = true;
                        }
                    }
                }
            }
            NodeState::Offline | NodeState::Degraded => {
                let kind = if sample.state == NodeState::Offline {
                    IncidentKind::Offline
                } else {
                    IncidentKind::Degraded
                };
                rt.recovery_streak = 0;
                rt.recovery_first_ts = None;
                let code = sample.reason_code.unwrap_or_else(|| match kind {
                    IncidentKind::Offline => "all_ports_timeout".into(),
                    IncidentKind::Degraded => "panel_disconnected".into(),
                });
                let summary = sample.reason_summary.unwrap_or_else(|| match kind {
                    IncidentKind::Offline => "全端口探测超时".into(),
                    IncidentKind::Degraded => "节点降级异常".into(),
                });

                if let Some(inc) = node.open_incident.as_mut() {
                    let b = upsert_bucket(&mut node.hourly, hour_ts);
                    if kind == IncidentKind::Offline {
                        b.offline_secs = b.offline_secs.saturating_add(delta_secs);
                    } else {
                        b.degraded_secs = b.degraded_secs.saturating_add(delta_secs);
                    }
                    if rt.frozen_at.take().is_some() {
                        inc.sleep_excluded_ms = inc
                            .sleep_excluded_ms
                            .saturating_add(rt.pending_sleep_excluded_ms);
                        rt.pending_sleep_excluded_ms = 0;
                        inc.duration_ms = inc.duration_ms.saturating_add(delta_ms);
                    } else if let Some(prev_ts) = rt.last_active_fault_ts {
                        let step = sample.ts.saturating_sub(prev_ts).clamp(0, max_delta_secs * 1000) as u64;
                        inc.duration_ms = inc.duration_ms.saturating_add(step.max(delta_ms));
                    } else {
                        inc.duration_ms = inc.duration_ms.saturating_add(delta_ms);
                    }
                    rt.last_active_fault_ts = Some(sample.ts);
                    inc.failed_probes = inc.failed_probes.saturating_add(1);
                    if inc.kind == IncidentKind::Degraded && kind == IncidentKind::Offline {
                        inc.kind = IncidentKind::Offline;
                        inc.reason_code = code;
                        inc.reason_summary = summary;
                        opened_offline_now = true;
                        transitioned = true;
                    }
                    push_unique_snippet(&mut inc.log_snippets, sample.log_snippet);
                } else {
                    if rt.pending_kind != Some(kind) {
                        rt.pending_since = sample.ts;
                        rt.pending_kind = Some(kind);
                        rt.pending_reason_code = code;
                        rt.pending_reason_summary = summary;
                        rt.pending_streak = 0;
                        rt.pending_bucket_secs.clear();
                        rt.pending_logs.clear();
                    }
                    rt.pending_streak += 1;
                    rt.pending_bucket_secs.push((hour_ts, delta_secs));
                    push_unique_snippet(&mut rt.pending_logs, sample.log_snippet);

                    let confirmed_kind = rt.pending_kind.unwrap_or(kind);
                    let sustained = !requires_sustained_degraded(confirmed_kind, &rt.pending_reason_code)
                        || sample.ts.saturating_sub(rt.pending_since) >= PANEL_DEGRADED_MIN_MS;
                    if rt.pending_streak >= ENTRY_STREAK && sustained {
                        for (p_hour, p_secs) in rt.pending_bucket_secs.drain(..) {
                            let b = upsert_bucket(&mut node.hourly, p_hour);
                            if confirmed_kind == IncidentKind::Offline {
                                b.offline_secs = b.offline_secs.saturating_add(p_secs);
                            } else {
                                b.degraded_secs = b.degraded_secs.saturating_add(p_secs);
                            }
                        }
                        let can_coalesce = node.incidents.last().is_some_and(|last| {
                            last.status == IncidentStatus::Resolved
                                && last
                                    .ended_at
                                    .is_some_and(|e| rt.pending_since.saturating_sub(e) <= COALESCE_WINDOW_MS)
                        });
                        if can_coalesce {
                            if let Some(mut prev) = node.incidents.pop() {
                                let was_degraded = prev.kind == IncidentKind::Degraded;
                                if confirmed_kind == IncidentKind::Offline {
                                    prev.kind = IncidentKind::Offline;
                                    prev.reason_code = rt.pending_reason_code.clone();
                                    prev.reason_summary = rt.pending_reason_summary.clone();
                                    if was_degraded {
                                        opened_offline_now = true;
                                    }
                                }
                                prev.status = IncidentStatus::Ongoing;
                                prev.ended_at = None;
                                prev.failed_probes = prev.failed_probes.saturating_add(rt.pending_streak);
                                let added = sample
                                    .ts
                                    .saturating_sub(rt.pending_since)
                                    .max(delta_ms as i64) as u64;
                                prev.duration_ms = prev.duration_ms.saturating_add(added);
                                for line in rt.pending_logs.drain(..) {
                                    push_unique_snippet(&mut prev.log_snippets, Some(line));
                                }
                                node.open_incident = Some(prev);
                            }
                        } else {
                            let dur = sample
                                .ts
                                .saturating_sub(rt.pending_since)
                                .max(delta_ms as i64) as u64;
                            let inc = StabilityIncident {
                                id: format!("inc-{}", rt.pending_since),
                                kind: confirmed_kind,
                                started_at: rt.pending_since,
                                ended_at: None,
                                duration_ms: dur,
                                sleep_excluded_ms: 0,
                                status: IncidentStatus::Ongoing,
                                reason_code: rt.pending_reason_code.clone(),
                                reason_summary: rt.pending_reason_summary.clone(),
                                failed_probes: rt.pending_streak,
                                log_snippets: std::mem::take(&mut rt.pending_logs),
                            };
                            node.open_incident = Some(inc);
                            if confirmed_kind == IncidentKind::Offline {
                                opened_offline_now = true;
                            }
                        }
                        rt.last_active_fault_ts = Some(sample.ts);
                        rt.clear_pending();
                        transitioned = true;
                    }
                }
            }
        }

        if opened_offline_now {
            let bucket = upsert_bucket(&mut node.hourly, hour_ts);
            bucket.outage_count = bucket.outage_count.saturating_add(1);
        }
        compact_node_buckets(node, sample.ts);

        let effective_state = Self::effective_state(node);
        let state_changed = transitioned || node.last_state != Some(effective_state);
        node.last_state = Some(effective_state);

        let update_event = state_changed.then(|| StabilityUpdateEvent {
            node_id: node_id.to_string(),
            current_state: effective_state,
            ongoing_incident: node.open_incident.clone(),
            updated_at: sample.ts,
        });
        SampleOutcome { effective_state, state_changed, update_event }
    }

    pub fn build_report(
        &self,
        node_id: &str,
        range: &str,
        now_ms: i64,
        minute_buckets: &[HistoryBucket],
    ) -> StabilityReport {
        report::build_report(node_id, range, now_ms, self.by_node.get(node_id), minute_buckets)
    }

    pub fn remove_node(&mut self, node_id: &str) {
        self.runtime.remove(node_id);
        if self.by_node.remove(node_id).is_some() {
            self.dirty = true;
        }
    }

    pub fn take_persist_snapshot(&mut self, force: bool) -> Option<PersistedStabilityMap> {
        if !self.dirty {
            return None;
        }
        if !force && self.last_flush.elapsed() < FLUSH_INTERVAL {
            return None;
        }
        self.dirty = false;
        self.last_flush = Instant::now();
        Some(self.by_node.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(ts: i64, state: NodeState, rtt: Option<f64>) -> StabilitySample {
        StabilitySample {
            ts,
            poll_interval_secs: 2,
            state,
            rtt_ms: rtt,
            rtt_method: rtt.map(|_| "uplink-tcp".into()),
            reason_code: (state != NodeState::Online).then(|| "all_ports_timeout".into()),
            reason_summary: (state != NodeState::Online).then(|| "全端口探测超时".into()),
            log_snippet: (state != NodeState::Online).then(|| "probe 203.0.113.10 timeout".into()),
            local_offline: false,
        }
    }

    #[test]
    fn single_glitch_is_ignored_and_flapping_within_90s_is_coalesced() {
        let mut store = StabilityStore::empty();
        let t0 = 1_700_000_000_000_i64;
        store.record_sample("n1", sample(t0, NodeState::Online, Some(120.0)));
        let g1 = store.record_sample("n1", sample(t0 + 2_000, NodeState::Offline, None));
        assert_eq!((g1.effective_state, store.by_node["n1"].hourly[0].offline_secs), (NodeState::Online, 0));
        store.record_sample("n1", sample(t0 + 4_000, NodeState::Online, Some(121.0)));
        assert!(store.by_node["n1"].open_incident.is_none() && store.by_node["n1"].incidents.is_empty());
        assert_eq!(store.by_node["n1"].hourly[0].offline_secs, 0);

        store.record_sample("n1", sample(t0 + 10_000, NodeState::Offline, None));
        let o2 = store.record_sample("n1", sample(t0 + 12_000, NodeState::Offline, None));
        assert!(o2.effective_state == NodeState::Offline && store.by_node["n1"].hourly[0].offline_secs > 0);
        let open = store.by_node["n1"].open_incident.as_ref().unwrap();
        assert!(open.started_at == t0 + 10_000 && open.log_snippets[0].contains("203.x.x.x"));

        store.record_sample("n1", sample(t0 + 20_000, NodeState::Online, Some(118.0)));
        store.record_sample("n1", sample(t0 + 22_000, NodeState::Online, Some(119.0)));
        assert!(store.by_node["n1"].open_incident.is_none() && store.by_node["n1"].incidents.len() == 1);
        assert_eq!(store.by_node["n1"].incidents[0].status, IncidentStatus::Resolved);

        store.record_sample("n1", sample(t0 + 50_000, NodeState::Offline, None));
        store.record_sample("n1", sample(t0 + 52_000, NodeState::Offline, None));
        assert!(store.by_node["n1"].incidents.is_empty());
        assert_eq!(store.by_node["n1"].open_incident.as_ref().unwrap().started_at, t0 + 10_000);

        store.record_sample("n1", sample(t0 + 60_000, NodeState::Online, Some(120.0)));
        store.record_sample("n1", sample(t0 + 62_000, NodeState::Online, Some(120.0)));
        assert_eq!((store.by_node["n1"].incidents.len(), store.by_node["n1"].incidents[0].failed_probes), (1, 4));
    }

    #[test]
    fn sleep_and_local_offline_never_cause_false_outage_or_inflated_duration() {
        let mut store = StabilityStore::empty();
        let t0 = 1_700_000_000_000_i64;
        store.record_sample("n1", sample(t0, NodeState::Online, Some(100.0)));
        store.record_sample("n1", sample(t0 + 2_000, NodeState::Offline, None));
        store.on_system_resume(t0 + 2_000, t0 + 4 * HOUR_MS);
        store.record_sample("n1", sample(t0 + 4 * HOUR_MS + 3_000, NodeState::Online, Some(102.0)));
        assert!(store.by_node["n1"].incidents.is_empty());
        assert!(store.by_node["n1"].open_incident.is_none());
        let total_obs: u32 = store.by_node["n1"].hourly.iter().map(|b| b.observed_secs()).sum();
        assert!(total_obs < 30, "4h sleep must not be counted as observed time, got {total_obs}s");

        let t1 = t0 + 5 * HOUR_MS;
        store.record_sample("n1", sample(t1, NodeState::Offline, None));
        store.record_sample("n1", sample(t1 + 2_000, NodeState::Offline, None));
        store.on_system_resume(t1 + 2_000, t1 + 3 * HOUR_MS);
        store.record_sample("n1", sample(t1 + 3 * HOUR_MS + 3_000, NodeState::Online, Some(105.0)));
        store.record_sample("n1", sample(t1 + 3 * HOUR_MS + 5_000, NodeState::Online, Some(105.0)));
        let inc = &store.by_node["n1"].incidents[0];
        assert!(inc.duration_ms < 10_000, "3h sleep must be excluded from outage duration");
        assert!(inc.sleep_excluded_ms >= 3 * HOUR_MS as u64 - 5_000);

        let mut local_down = sample(t1 + 3 * HOUR_MS + 10_000, NodeState::Offline, None);
        local_down.local_offline = true;
        store.record_sample("n1", local_down.clone());
        local_down.ts += 2_000;
        store.record_sample("n1", local_down);
        assert!(store.by_node["n1"].open_incident.is_none());
        assert_eq!(store.by_node["n1"].incidents.len(), 1);
    }

    #[test]
    fn restart_after_downtime_closes_stale_open_incident_at_last_heartbeat() {
        let mut store = StabilityStore::empty();
        let t0 = 1_700_000_000_000_i64;
        store.record_sample("n1", sample(t0, NodeState::Offline, None));
        store.record_sample("n1", sample(t0 + 2_000, NodeState::Offline, None));
        store.on_system_resume(t0 + 3_000, t0 + 3_000 + HOUR_MS);
        store.prepare_for_exit(t0 + 5_000 + HOUR_MS);
        let reloaded = StabilityStore::from_persisted(store.take_persist_snapshot(true).unwrap(), t0 + 2 * HOUR_MS);
        let inc = &reloaded.by_node["n1"].incidents[0];
        assert!(reloaded.by_node["n1"].open_incident.is_none() && reloaded.by_node["n1"].incidents.len() == 1);
        assert_eq!((inc.status, inc.ended_at, inc.duration_ms), (IncidentStatus::InterruptedByExit, Some(t0 + 5_000 + HOUR_MS), 5_000));
    }

    #[test]
    fn hourly_buckets_older_than_90_days_compact_into_daily_buckets() {
        let mut store = StabilityStore::empty();
        let day0 = 1_700_000_000_000_i64.div_euclid(DAY_MS) * DAY_MS;
        store.record_sample("n1", sample(day0 + 1_000, NodeState::Online, Some(100.0)));
        store.record_sample("n1", sample(day0 + 95 * DAY_MS, NodeState::Online, Some(110.0)));
        assert_eq!((store.by_node["n1"].daily.len(), store.by_node["n1"].daily[0].ts, store.by_node["n1"].hourly.len()), (1, day0, 1));
    }

    #[test]
    fn brief_ssh_tunnel_blip_is_ignored_while_sustained_or_xray_stop_opens() {
        let mut store = StabilityStore::empty();
        let t0 = 1_700_000_000_000_i64;
        let deg = |ts, code: &str| StabilitySample { reason_code: Some(code.into()), ..sample(ts, NodeState::Degraded, Some(180.0)) };
        store.record_sample("n1", deg(t0, "ssh_tunnel_paused"));
        store.record_sample("n1", deg(t0 + 3_000, "ssh_tunnel_paused"));
        assert!(store.by_node["n1"].open_incident.is_none());
        store.record_sample("n1", deg(t0 + PANEL_DEGRADED_MIN_MS, "ssh_tunnel_paused"));
        assert_eq!(store.by_node["n1"].open_incident.as_ref().map(|i| i.reason_code.as_str()), Some("ssh_tunnel_paused"));
        store.record_sample("n2", deg(t0, "xray_stopped"));
        store.record_sample("n2", deg(t0 + 2_000, "xray_stopped"));
        assert_eq!(store.by_node["n2"].open_incident.as_ref().map(|i| i.reason_code.as_str()), Some("xray_stopped"));
    }
}
