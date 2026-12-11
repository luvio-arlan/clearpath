use crate::models::{HistoryBucket, LocalShieldStatus, NodeState, TelemetryPoint, XuiStatus};
use crate::storage;
use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

pub const MAX_FINE_HISTORY: usize = 60;
pub const MAX_24H_BUCKETS: usize = 1440;
const BUCKET_MS: i64 = 60_000;
const WINDOW_24H_MS: i64 = 24 * 60 * 60 * 1000;
const CHART_GROUP_MS: i64 = 5 * BUCKET_MS;
const FLUSH_INTERVAL: Duration = Duration::from_secs(300);

fn summarize_bucket_state(online: u32, degraded: u32, offline: u32) -> Option<NodeState> {
    let total = online.saturating_add(degraded).saturating_add(offline);
    if total == 0 {
        None
    } else if offline > 0 && offline.saturating_mul(2) >= total {
        Some(NodeState::Offline)
    } else if offline > 0 || degraded > 0 {
        Some(NodeState::Degraded)
    } else {
        Some(NodeState::Online)
    }
}

pub fn downsample_buckets(buckets: &[HistoryBucket], group_ms: i64) -> Vec<HistoryBucket> {
    if group_ms <= 0 {
        return Vec::new();
    }
    #[derive(Default)]
    struct Group<'a> {
        ts: i64,
        rtt_weighted_sum: f64,
        rtt_weight: f64,
        rtt_method: Option<&'a str>,
        online: u64,
        degraded: u64,
        offline: u64,
        missing: f64,
        worst_p95: Option<f64>,
        local_down_sum: u128,
        vps_down_sum: u128,
        vps_samples: u64,
        xui_connected_samples: u64,
        xui_disconnected_samples: u64,
        samples: u64,
    }
    impl Group<'_> {
        fn finish(self) -> HistoryBucket {
            let n = self.samples.max(1);
            let xui_connected = if self.xui_connected_samples == 0 && self.xui_disconnected_samples == 0 {
                None
            } else {
                Some(self.xui_connected_samples >= self.xui_disconnected_samples)
            };
            let online = u32::try_from(self.online).unwrap_or(u32::MAX);
            let degraded = u32::try_from(self.degraded).unwrap_or(u32::MAX);
            let offline = u32::try_from(self.offline).unwrap_or(u32::MAX);
            HistoryBucket {
                ts: self.ts,
                avg_rtt_ms: (self.rtt_weight > 0.0)
                    .then(|| ((self.rtt_weighted_sum / self.rtt_weight) * 10.0).round() / 10.0),
                p95_rtt_ms: self.worst_p95,
                rtt_method: self.rtt_method.map(str::to_string),
                state: summarize_bucket_state(online, degraded, offline),
                online_samples: online,
                degraded_samples: degraded,
                offline_samples: offline,
                loss_pct: ((self.missing / n as f64) * 100.0 * 10.0).round() / 10.0,
                avg_local_down_bps: (self.local_down_sum / n as u128) as u64,
                avg_vps_down_bps: (self.vps_samples > 0)
                    .then(|| (self.vps_down_sum / self.vps_samples as u128) as u64),
                xui_connected,
                samples: u32::try_from(self.samples).unwrap_or(u32::MAX),
            }
        }
    }

    let mut out = Vec::new();
    let mut current: Option<Group<'_>> = None;
    for b in buckets {
        let group_ts = b.ts.div_euclid(group_ms).saturating_mul(group_ms);
        if current.as_ref().is_some_and(|g| g.ts != group_ts) {
            out.extend(current.take().map(Group::finish));
        }
        let g = current.get_or_insert_with(|| Group { ts: group_ts, ..Default::default() });
        let samples = b.samples.max(1);
        let missing = (b.loss_pct.clamp(0.0, 100.0) / 100.0 * samples as f64).round();
        if let Some(avg) = b.avg_rtt_ms {
            let ok = (samples as f64 - missing).max(1.0);
            g.rtt_weighted_sum += avg * ok;
            g.rtt_weight += ok;
        }
        if let Some(method) = b.rtt_method.as_deref() {
            g.rtt_method = Some(method);
        }
        if b.online_samples > 0 || b.degraded_samples > 0 || b.offline_samples > 0 {
            g.online = g.online.saturating_add(u64::from(b.online_samples));
            g.degraded = g.degraded.saturating_add(u64::from(b.degraded_samples));
            g.offline = g.offline.saturating_add(u64::from(b.offline_samples));
        } else if let Some(st) = b.state {
            match st {
                NodeState::Online => g.online = g.online.saturating_add(u64::from(samples)),
                NodeState::Degraded => g.degraded = g.degraded.saturating_add(u64::from(samples)),
                NodeState::Offline => g.offline = g.offline.saturating_add(u64::from(samples)),
            }
        }
        g.missing += missing;
        g.worst_p95 = match (g.worst_p95, b.p95_rtt_ms) {
            (Some(x), Some(y)) => Some(x.max(y)),
            (x, y) => x.or(y),
        };
        g.local_down_sum = g.local_down_sum.saturating_add(b.avg_local_down_bps as u128 * samples as u128);
        match b.xui_connected {
            Some(true) => {
                g.xui_connected_samples = g.xui_connected_samples.saturating_add(u64::from(samples));
                if let Some(vps) = b.avg_vps_down_bps {
                    g.vps_down_sum = g.vps_down_sum.saturating_add(vps as u128 * samples as u128);
                    g.vps_samples = g.vps_samples.saturating_add(u64::from(samples));
                }
            }
            Some(false) => {
                g.xui_disconnected_samples = g.xui_disconnected_samples.saturating_add(u64::from(samples));
            }
            None => {
                if let Some(vps) = b.avg_vps_down_bps {
                    g.vps_down_sum = g.vps_down_sum.saturating_add(vps as u128 * samples as u128);
                    g.vps_samples = g.vps_samples.saturating_add(u64::from(samples));
                }
            }
        }
        g.samples = g.samples.saturating_add(u64::from(samples));
    }
    out.extend(current.map(Group::finish));
    out
}

pub fn compute_smoothed_rtt(history: &[TelemetryPoint], latest: Option<f64>) -> Option<f64> {
    let mut recent: Vec<f64> = history.iter().rev().take(5).filter_map(|p| p.rtt_ms).collect();
    if recent.is_empty() {
        return latest;
    }
    let last_two_missing = history.len() >= 2 && history.iter().rev().take(2).all(|p| p.rtt_ms.is_none());
    if last_two_missing {
        return None;
    }
    recent.sort_by(|a, b| a.total_cmp(b));
    Some((recent[recent.len() / 2] * 10.0).round() / 10.0)
}

pub fn health_status_for_score(score: u32) -> String {
    if score >= 85 {
        "optimal".to_string()
    } else if score >= 60 {
        "degraded".to_string()
    } else {
        "critical".to_string()
    }
}

#[cfg(test)]
pub fn compute_health_score(
    rtt_ms: Option<f64>,
    loss_pct: f64,
    xui: &XuiStatus,
    shield: &LocalShieldStatus,
) -> (u32, String) {
    let fail_streak = if xui.connected { 0 } else { 2 };
    compute_health_score_with_streak(rtt_ms, loss_pct, xui, shield, fail_streak)
}

pub fn compute_health_score_with_streak(
    rtt_ms: Option<f64>,
    loss_pct: f64,
    xui: &XuiStatus,
    shield: &LocalShieldStatus,
    xui_fail_streak: u32,
) -> (u32, String) {
    let mut score: i32 = 100;

    if rtt_ms.is_none() {
        score -= 40;
    } else if let Some(r) = rtt_ms {
        if r > 500.0 {
            let extra = (((r - 500.0) / 150.0) * 8.0).min(8.0).round() as i32;
            score -= 22 + extra;
        } else if r > 320.0 {
            let extra = (((r - 320.0) / 180.0) * 14.0).round() as i32;
            score -= 8 + extra;
        } else if r > 200.0 {
            let penalty = (((r - 200.0) / 120.0) * 8.0).round() as i32;
            score -= penalty;
        }
    }

    if loss_pct > 0.0 {
        score -= (loss_pct * 2.0).round().clamp(1.0, 25.0) as i32;
    }

    if !xui.connected && xui.panel_transport != "none" {
        score -= if xui_fail_streak >= 2 { 18 } else { 4 };
    } else if xui.connected {
        if xui.xray_state != "running" {
            score -= 25;
        }
        if xui.cpu_percent > 75.0 {
            let cpu_pen = (((xui.cpu_percent - 75.0) / 20.0) * 10.0).clamp(0.0, 10.0).round() as i32;
            score -= cpu_pen;
        }
        if xui.mem_total > 0 {
            let mem_ratio = xui.mem_used as f64 / xui.mem_total as f64;
            if mem_ratio > 0.82 {
                let mem_pen = (((mem_ratio - 0.82) / 0.14) * 10.0).clamp(0.0, 10.0).round() as i32;
                score -= mem_pen;
            }
        }
    }

    if shield.ipv6_leak == Some(true) {
        score -= 15;
    }
    if shield.mihomo_connected && shield.quic_blocked == Some(false) {
        score -= 5;
    }

    let clamped = score.clamp(0, 100) as u32;
    (clamped, health_status_for_score(clamped))
}

pub fn compute_rtt_metrics(history: &VecDeque<TelemetryPoint>, epoch_ts: i64) -> (f64, f64) {
    if history.is_empty() {
        return (0.0, 0.0);
    }
    let total = history.len() as f64;
    let missing = history.iter().filter(|pt| pt.rtt_ms.is_none()).count() as f64;
    let recent: Vec<f64> = history
        .iter()
        .rev()
        .filter(|pt| pt.ts >= epoch_ts)
        .filter_map(|pt| pt.rtt_ms)
        .take(16)
        .collect();
    let mut diffs: Vec<f64> = recent.windows(2).map(|w| (w[0] - w[1]).abs()).collect();
    let jitter = if diffs.is_empty() {
        0.0
    } else {
        diffs.sort_by(|a, b| a.total_cmp(b));
        let keep = diffs.len() - (diffs.len() / 4);
        let mean = diffs[..keep].iter().sum::<f64>() / keep.max(1) as f64;
        (mean * 10.0).round() / 10.0
    };
    let loss_pct = ((missing / total) * 100.0 * 10.0).round() / 10.0;
    (jitter, loss_pct)
}

pub fn since_epoch(history: &[TelemetryPoint], epoch_ts: i64) -> &[TelemetryPoint] {
    let start = history.partition_point(|pt| pt.ts < epoch_ts);
    &history[start..]
}

#[derive(Default)]
struct MinuteAccumulator {
    minute_ts: i64,
    rtts: Vec<f64>,
    rtt_method: Option<String>,
    online_samples: u32,
    degraded_samples: u32,
    offline_samples: u32,
    missing: u32,
    samples: u32,
    sum_local_down: u128,
    sum_vps_down: u128,
    vps_samples: u32,
    xui_connected_samples: u32,
    xui_disconnected_samples: u32,
}

impl MinuteAccumulator {
    fn new(minute_ts: i64) -> Self { Self { minute_ts, ..Default::default() } }

    fn push(&mut self, pt: &TelemetryPoint) {
        self.samples += 1;
        match pt.rtt_ms {
            Some(v) => self.rtts.push(v),
            None => self.missing += 1,
        }
        if pt.rtt_method.is_some() {
            self.rtt_method = pt.rtt_method.clone();
        }
        let st = pt.node_state.unwrap_or_else(|| {
            if pt.rtt_ms.is_none() && pt.xui_connected != Some(true) {
                NodeState::Offline
            } else if pt.xui_connected == Some(false) {
                NodeState::Degraded
            } else {
                NodeState::Online
            }
        });
        match st {
            NodeState::Online => self.online_samples += 1,
            NodeState::Degraded => self.degraded_samples += 1,
            NodeState::Offline => self.offline_samples += 1,
        }
        self.sum_local_down += pt.local_down_bps as u128;
        match pt.xui_connected {
            Some(true) => {
                self.sum_vps_down += pt.vps_down_bps as u128;
                self.vps_samples += 1;
                self.xui_connected_samples += 1;
            }
            Some(false) => self.xui_disconnected_samples += 1,
            None => {}
        }
    }

    fn to_bucket(&self) -> HistoryBucket {
        let samples = self.samples.max(1);
        let (avg_rtt_ms, p95_rtt_ms) = if self.rtts.is_empty() {
            (None, None)
        } else {
            let mut sorted = self.rtts.clone();
            sorted.sort_by(|a, b| a.total_cmp(b));
            let avg = sorted.iter().sum::<f64>() / sorted.len() as f64;
            let p95_idx = (((sorted.len() as f64) * 0.95).ceil() as usize)
                .saturating_sub(1)
                .min(sorted.len() - 1);
            (
                Some((avg * 10.0).round() / 10.0),
                Some((sorted[p95_idx] * 10.0).round() / 10.0),
            )
        };
        let loss_pct = ((self.missing as f64 / samples as f64) * 100.0 * 10.0).round() / 10.0;
        let xui_connected = if self.xui_connected_samples == 0 && self.xui_disconnected_samples == 0 {
            None
        } else {
            Some(self.xui_connected_samples >= self.xui_disconnected_samples)
        };
        HistoryBucket {
            ts: self.minute_ts,
            avg_rtt_ms,
            p95_rtt_ms,
            rtt_method: self.rtt_method.clone(),
            state: summarize_bucket_state(self.online_samples, self.degraded_samples, self.offline_samples),
            online_samples: self.online_samples,
            degraded_samples: self.degraded_samples,
            offline_samples: self.offline_samples,
            loss_pct,
            avg_local_down_bps: (self.sum_local_down / samples as u128) as u64,
            avg_vps_down_bps: (self.vps_samples > 0)
                .then(|| (self.sum_vps_down / self.vps_samples as u128) as u64),
            xui_connected,
            samples: self.samples,
        }
    }
}

pub struct HistoryStore {
    fine: HashMap<String, VecDeque<TelemetryPoint>>,
    buckets: HashMap<String, VecDeque<HistoryBucket>>,
    accumulators: HashMap<String, MinuteAccumulator>,
    score_state: HashMap<String, (f64, u32)>,
    xui_fail_streak: HashMap<String, u32>,
    rtt_epoch: HashMap<String, i64>,
    dirty: bool,
    last_flush: Instant,
}

impl Default for HistoryStore {
    fn default() -> Self {
        Self::empty()
    }
}

impl HistoryStore {
    pub fn load() -> Self {
        Self {
            buckets: storage::load_history_buckets(),
            ..Self::empty()
        }
    }

    pub fn empty() -> Self {
        Self {
            fine: HashMap::new(),
            buckets: HashMap::new(),
            accumulators: HashMap::new(),
            score_state: HashMap::new(),
            xui_fail_streak: HashMap::new(),
            rtt_epoch: HashMap::new(),
            dirty: false,
            last_flush: Instant::now(),
        }
    }

    pub fn push_fine_only(
        &mut self,
        node_id: &str,
        pt: TelemetryPoint,
        seed_if_empty: impl FnOnce() -> VecDeque<TelemetryPoint>,
    ) -> (Vec<TelemetryPoint>, f64, f64) {
        let ring = self.fine.entry(node_id.to_string()).or_insert_with(seed_if_empty);
        if ring.len() >= MAX_FINE_HISTORY {
            ring.pop_front();
        }
        ring.push_back(pt);
        let epoch = self.rtt_epoch.get(node_id).copied().unwrap_or(i64::MIN);
        let (j, loss) = compute_rtt_metrics(ring, epoch);
        (ring.iter().cloned().collect(), j, loss)
    }

    pub fn mark_rtt_epoch(&mut self, node_id: &str, ts: i64) {
        self.rtt_epoch.insert(node_id.to_string(), ts);
    }

    pub fn rtt_epoch(&self, node_id: &str) -> i64 {
        self.rtt_epoch.get(node_id).copied().unwrap_or(i64::MIN)
    }

    pub fn record_minute_bucket(&mut self, node_id: &str, pt: &TelemetryPoint) {
        let minute_ts = (pt.ts / BUCKET_MS) * BUCKET_MS;
        let acc = self
            .accumulators
            .entry(node_id.to_string())
            .or_insert_with(|| MinuteAccumulator::new(minute_ts));

        if acc.minute_ts != minute_ts && acc.samples > 0 {
            let finished = acc.to_bucket();
            let ring = self
                .buckets
                .entry(node_id.to_string())
                .or_insert_with(|| VecDeque::with_capacity(MAX_24H_BUCKETS));
            while ring.len() >= MAX_24H_BUCKETS || ring.front().is_some_and(|b| b.ts < pt.ts - WINDOW_24H_MS) {
                ring.pop_front();
            }
            ring.push_back(finished);
            self.dirty = true;
            *acc = MinuteAccumulator::new(minute_ts);
        }
        acc.push(pt);
    }

    pub fn record_real(&mut self, node_id: &str, pt: TelemetryPoint) -> (Vec<TelemetryPoint>, f64, f64) {
        self.record_minute_bucket(node_id, &pt);
        self.push_fine_only(node_id, pt, || VecDeque::with_capacity(MAX_FINE_HISTORY))
    }

    pub fn get_24h_minute_buckets(&self, node_id: &str, now_ms: i64) -> Vec<HistoryBucket> {
        let window = now_ms.saturating_sub(WINDOW_24H_MS)..=now_ms;
        let mut minutes: Vec<HistoryBucket> = self
            .buckets
            .get(node_id)
            .map(|q| q.iter().filter(|b| window.contains(&b.ts)).cloned().collect())
            .unwrap_or_default();
        if let Some(acc) = self.accumulators.get(node_id) {
            if acc.samples > 0 && window.contains(&acc.minute_ts) {
                minutes.push(acc.to_bucket());
            }
        }
        minutes
    }

    pub fn get_24h_buckets(&self, node_id: &str, now_ms: i64) -> Vec<HistoryBucket> {
        downsample_buckets(&self.get_24h_minute_buckets(node_id, now_ms), CHART_GROUP_MS)
    }

    pub fn flush_partial_minutes(&mut self) {
        for (node_id, acc) in self.accumulators.drain() {
            if acc.samples == 0 {
                continue;
            }
            let ring = self.buckets.entry(node_id).or_default();
            if ring.len() >= MAX_24H_BUCKETS {
                ring.pop_front();
            }
            ring.push_back(acc.to_bucket());
            self.dirty = true;
        }
    }

    pub fn record_xui_connectivity(&mut self, node_id: &str, connected: bool) -> u32 {
        if connected {
            self.xui_fail_streak.insert(node_id.to_string(), 0);
            0
        } else {
            let entry = self.xui_fail_streak.entry(node_id.to_string()).or_insert(0);
            *entry = entry.saturating_add(1);
            *entry
        }
    }

    pub fn xui_fail_streak(&self, node_id: &str) -> u32 {
        self.xui_fail_streak.get(node_id).copied().unwrap_or(0)
    }

    pub fn reset_xui_streak(&mut self, node_id: &str) {
        self.xui_fail_streak.insert(node_id.to_string(), 0);
    }

    pub fn smooth_health_score(&mut self, node_id: &str, raw_score: u32, fast_react: bool) -> (u32, String) {
        let clamped_raw = raw_score.min(100);
        let displayed = match self.score_state.get_mut(node_id) {
            None => {
                self.score_state
                    .insert(node_id.to_string(), (clamped_raw as f64, clamped_raw));
                clamped_raw
            }
            Some((ema, shown)) => {
                let alpha = if fast_react { 0.65 } else { 0.25 };
                *ema += alpha * (clamped_raw as f64 - *ema);
                if fast_react || (*ema - *shown as f64).abs() >= 0.75 {
                    *shown = ema.round().clamp(0.0, 100.0) as u32;
                }
                *shown
            }
        };
        (displayed, health_status_for_score(displayed))
    }

    pub fn peek_snapshot_metrics(&self, node_id: &str) -> (Vec<TelemetryPoint>, f64, f64, u32, String) {
        let fine = self.fine.get(node_id);
        let (j, loss) = fine.map(|q| compute_rtt_metrics(q, self.rtt_epoch(node_id))).unwrap_or((0.0, 0.0));
        let score = self.score_state.get(node_id).map_or(100, |(_, shown)| *shown);
        (fine.map(|q| q.iter().cloned().collect()).unwrap_or_default(), j, loss, score, health_status_for_score(score))
    }

    pub fn remove_node(&mut self, node_id: &str) {
        self.fine.remove(node_id);
        self.accumulators.remove(node_id);
        self.score_state.remove(node_id);
        self.xui_fail_streak.remove(node_id);
        self.rtt_epoch.remove(node_id);
        if self.buckets.remove(node_id).is_some() {
            self.dirty = true;
        }
    }

    pub fn take_persist_snapshot(&mut self, force: bool) -> Option<HashMap<String, VecDeque<HistoryBucket>>> {
        if !self.dirty {
            return None;
        }
        if !force && self.last_flush.elapsed() < FLUSH_INTERVAL {
            return None;
        }
        self.dirty = false;
        self.last_flush = Instant::now();
        Some(self.buckets.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pt(ts: i64, rtt: Option<f64>) -> TelemetryPoint {
        TelemetryPoint {
            ts,
            rtt_ms: rtt,
            ..Default::default()
        }
    }

    #[test]
    fn rtt_method_switch_does_not_count_as_jitter_but_loss_spans_all() {
        let ring: VecDeque<_> = [
            pt(1, Some(120.0)),
            pt(2, Some(122.0)),
            pt(3, Some(180.0)),
            pt(4, None),
            pt(5, Some(182.0)),
        ]
        .into();
        let (mixed_jitter, _) = compute_rtt_metrics(&ring, i64::MIN);
        let (jitter, loss) = compute_rtt_metrics(&ring, 3);
        assert!(mixed_jitter > 20.0);
        assert_eq!(jitter, 2.0);
        assert_eq!(loss, 20.0);
        let all: Vec<_> = ring.into_iter().collect();
        assert_eq!(since_epoch(&all, 3).len(), 3);
        assert_eq!(since_epoch(&all, i64::MIN).len(), 5);
    }

    #[test]
    fn health_score_penalizes_loss_and_leak() {
        let mut xui = XuiStatus { connected: true, xray_state: "running".into(), mem_used: 400, mem_total: 1000, ..Default::default() };
        let mut shield = LocalShieldStatus { mihomo_connected: true, quic_blocked: Some(true), ipv6_leak: Some(false), ..Default::default() };
        assert_eq!(compute_health_score(Some(140.0), 0.0, &xui, &shield), (100, "optimal".into()));

        shield.ipv6_leak = Some(true);
        xui.xray_state = "stopped".into();
        let (degraded_score, degraded_status) = compute_health_score(Some(290.0), 6.0, &xui, &shield);
        assert!(degraded_score < 60 && degraded_status == "critical");
    }

    #[test]
    fn health_score_rtt_curve_has_no_abrupt_cliffs() {
        let xui = XuiStatus { connected: true, xray_state: "running".into(), mem_used: 350, mem_total: 1000, ..Default::default() };
        let shield = LocalShieldStatus { mihomo_connected: true, quic_blocked: Some(true), ipv6_leak: Some(false), ..Default::default() };
        let (s275, _) = compute_health_score(Some(275.0), 0.0, &xui, &shield);
        let (s285, _) = compute_health_score(Some(285.0), 0.0, &xui, &shield);
        assert!(s275 >= s285 && s275 - s285 <= 2);
    }

    #[test]
    fn minute_bucket_aggregates_p95_and_caps_24h() {
        let mut store = HistoryStore::empty();
        for (i, rtt) in [Some(100.0), Some(120.0), Some(140.0), None].into_iter().enumerate() {
            store.record_real("n1", TelemetryPoint {
                ts: 60_000 + (i as i64) * 2000, rtt_ms: rtt, rtt_method: Some("uplink-tcp".into()),
                node_state: Some(if rtt.is_some() { NodeState::Online } else { NodeState::Degraded }),
                vps_down_bps: 1000, vps_up_bps: 200, xui_connected: Some(true),
                local_down_bps: 900, local_up_bps: 100,
            });
        }
        store.record_real("n1", TelemetryPoint {
            ts: 120_000, rtt_ms: Some(150.0), rtt_method: Some("uplink-tcp".into()),
            node_state: Some(NodeState::Online), vps_down_bps: 2000, vps_up_bps: 300,
            xui_connected: Some(true), local_down_bps: 1800, local_up_bps: 200,
        });
        let minutes = store.buckets.get("n1").expect("minute ring");
        assert_eq!(minutes.len(), 1);
        assert_eq!(minutes[0].avg_rtt_ms, Some(120.0));
        assert_eq!(minutes[0].p95_rtt_ms, Some(140.0));
        assert_eq!(minutes[0].loss_pct, 25.0);
        assert_eq!(minutes[0].rtt_method.as_deref(), Some("uplink-tcp"));
        assert_eq!(minutes[0].xui_connected, Some(true));
        assert_eq!(minutes[0].avg_vps_down_bps, Some(1000));

        let chart = store.get_24h_buckets("n1", 125_000);
        assert_eq!(chart.len(), 1);
        assert_eq!(chart[0].samples, 5);
        assert_eq!(chart[0].loss_pct, 20.0);
        assert_eq!(chart[0].p95_rtt_ms, Some(150.0));
        assert_eq!(chart[0].avg_rtt_ms, Some(127.5));
        assert_eq!(chart[0].rtt_method.as_deref(), Some("uplink-tcp"));
        assert_eq!(chart[0].xui_connected, Some(true));
    }

    #[test]
    fn health_score_stays_steady_under_cross_pacific_jitter_and_1tick_xui_hiccup() {
        let mut store = HistoryStore::empty();
        let healthy_xui = XuiStatus {
            connected: true,
            xray_state: "running".into(),
            cpu_percent: 12.0,
            mem_used: 350,
            mem_total: 1000,
            ..Default::default()
        };
        let offline_xui = XuiStatus { connected: false, xray_state: "unknown".into(), ..Default::default() };
        let shield = LocalShieldStatus { mihomo_connected: true, quic_blocked: Some(true), ipv6_leak: Some(false), ..Default::default() };
        let samples = [213.0, 224.0, 236.0, 306.0, 232.0, 218.0, 338.0, 226.0, 215.0, 295.0, 220.0];
        let mut scores = Vec::new();
        for (idx, rtt) in samples.into_iter().enumerate() {
            let (hist, _j, loss) = store.record_real("n1", pt(1_000_000 + (idx as i64) * 2000, Some(rtt)));
            let xui = if idx == 5 { &offline_xui } else { &healthy_xui };
            let streak = store.record_xui_connectivity("n1", xui.connected);
            let smoothed_rtt = compute_smoothed_rtt(&hist, Some(rtt));
            let (raw, _) = compute_health_score_with_streak(smoothed_rtt, loss, xui, &shield, streak);
            scores.push(store.smooth_health_score("n1", raw, false).0);
        }
        assert!(*scores.iter().min().unwrap() >= 94);
        assert!(*scores.iter().max().unwrap() - *scores.iter().min().unwrap() <= 4);
        let lite_xui = XuiStatus { panel_transport: "none".into(), ..Default::default() };
        assert_eq!(compute_health_score(Some(140.0), 0.0, &lite_xui, &shield).0, 100);
    }

    #[test]
    fn jitter_trims_isolated_spike_but_reports_real_oscillation() {
        let spiked: VecDeque<_> = [200.0, 204.0, 198.0, 680.0, 202.0, 206.0, 200.0, 205.0, 199.0, 203.0]
            .into_iter().enumerate().map(|(i, v)| pt(i as i64, Some(v))).collect();
        assert!(compute_rtt_metrics(&spiked, 0).0 <= 10.0);
        let noisy: VecDeque<_> = [200.0, 320.0, 195.0, 340.0, 210.0, 330.0, 190.0, 325.0, 205.0, 335.0]
            .into_iter().enumerate().map(|(i, v)| pt(i as i64, Some(v))).collect();
        assert!(compute_rtt_metrics(&noisy, 0).0 >= 110.0);
    }
}
