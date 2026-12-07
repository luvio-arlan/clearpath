use super::models::*;
use super::{DAY_MS, HOUR_MS};
use crate::models::HistoryBucket;
use std::collections::{HashMap, VecDeque};

const MIN_MS: i64 = 60_000;

fn bucket_from_minute(b: &HistoryBucket) -> StabilityRollupBucket {
    let total = b.samples.max(1);
    let has_split = b.online_samples > 0 || b.degraded_samples > 0 || b.offline_samples > 0;
    let (online_n, degraded_n, offline_n) = if has_split {
        (b.online_samples, b.degraded_samples, b.offline_samples)
    } else if b.avg_rtt_ms.is_none() && b.loss_pct >= 99.9 {
        (0, 0, total)
    } else if b.xui_connected == Some(false) && total >= 2 {
        (0, total, 0)
    } else {
        // Legacy partial loss or single-probe cold switch with valid RTT is not an outage/degraded incident.
        (total, 0, 0)
    };
    let sum_n = (online_n + degraded_n + offline_n).max(1);
    let offline_secs = ((f64::from(offline_n) / f64::from(sum_n)) * 60.0).round() as u32;
    let degraded_secs = ((f64::from(degraded_n) / f64::from(sum_n)) * 60.0).round() as u32;
    let online_secs = 60_u32.saturating_sub(offline_secs.saturating_add(degraded_secs));
    let loss_samples = ((b.loss_pct.clamp(0.0, 100.0) / 100.0) * f64::from(total)).round() as u32;
    let ok_samples = total.saturating_sub(loss_samples);
    let (rtt_sum_ms, rtt_count) = match b.avg_rtt_ms {
        Some(v) if v.is_finite() && v > 0.0 => (v * f64::from(ok_samples.max(1)), ok_samples.max(1)),
        _ => (0.0, 0),
    };
    StabilityRollupBucket {
        ts: b.ts,
        online_secs,
        degraded_secs,
        offline_secs,
        samples: total,
        rtt_sum_ms,
        rtt_count,
        p95_rtt_ms: b.p95_rtt_ms,
        loss_samples,
        rtt_method: b.rtt_method.clone(),
        outage_count: 0,
    }
}

/// Converts legacy 1-minute `history.json` buckets into hourly stability rollups for v1->v2 migration.
pub fn rollup_from_history_buckets(
    history: &HashMap<String, VecDeque<HistoryBucket>>,
) -> PersistedStabilityMap {
    let mut out = PersistedStabilityMap::new();
    for (node_id, ring) in history {
        if ring.is_empty() {
            continue;
        }
        let mut sorted: Vec<&HistoryBucket> = ring.iter().collect();
        sorted.sort_by_key(|b| b.ts);
        let mut by_hour: HashMap<i64, StabilityRollupBucket> = HashMap::new();
        let mut prev_offline_ts: Option<i64> = None;
        for b in sorted {
            let min_bucket = bucket_from_minute(b);
            let is_offline = min_bucket.offline_secs > 0;
            let starts_run = is_offline && prev_offline_ts.is_none_or(|p| b.ts - p > MIN_MS * 2);
            prev_offline_ts = is_offline.then_some(b.ts);
            let hour_ts = b.ts.div_euclid(HOUR_MS) * HOUR_MS;
            let entry = by_hour
                .entry(hour_ts)
                .or_insert_with(|| StabilityRollupBucket { ts: hour_ts, ..Default::default() });
            entry.merge(&min_bucket);
            if starts_run {
                entry.outage_count = entry.outage_count.saturating_add(1);
            }
        }
        let mut hourly: Vec<StabilityRollupBucket> = by_hour.into_values().collect();
        hourly.sort_by_key(|b| b.ts);
        let last_heartbeat_ms = ring.back().map(|b| b.ts + MIN_MS);
        out.insert(
            node_id.clone(),
            PersistedNodeStability {
                hourly,
                last_heartbeat_ms,
                ..Default::default()
            },
        );
    }
    out
}

fn slot_state(b: &StabilityRollupBucket) -> Option<NodeState> {
    let obs = b.observed_secs();
    if obs == 0 {
        return None;
    }
    if b.offline_secs > 0 || b.outage_count > 0 {
        Some(NodeState::Offline)
    } else if b.degraded_secs >= 30 || b.degraded_secs.saturating_mul(10) >= obs {
        Some(NodeState::Degraded)
    } else {
        Some(NodeState::Online)
    }
}

fn slot_uptime_pct(b: &StabilityRollupBucket) -> Option<f64> {
    let obs = b.observed_secs();
    if obs == 0 {
        return None;
    }
    let up = b.online_secs.saturating_add(b.degraded_secs);
    Some(((f64::from(up) / f64::from(obs)) * 10_000.0).round() / 100.0)
}

fn aggregate_slots(
    buckets: &[StabilityRollupBucket],
    window_start: i64,
    window_end: i64,
    step_ms: i64,
) -> Vec<StabilitySlot> {
    if step_ms <= 0 || window_end <= window_start {
        return Vec::new();
    }
    let count = ((window_end - window_start + step_ms - 1) / step_ms).clamp(1, 96) as usize;
    // Snap slot boundaries to clean clock steps so bars never jitter or split minutes on refresh.
    let aligned_end = if window_end.rem_euclid(step_ms) == 0 {
        window_end
    } else {
        (window_end.div_euclid(step_ms) + 1) * step_ms
    };
    let aligned_start = aligned_end - (count as i64) * step_ms;
    let mut acc: Vec<StabilityRollupBucket> = (0..count)
        .map(|i| StabilityRollupBucket {
            ts: aligned_start + (i as i64) * step_ms,
            ..Default::default()
        })
        .collect();
    for b in buckets {
        if b.ts < aligned_start || b.ts >= aligned_end {
            continue;
        }
        let idx = ((b.ts - aligned_start) / step_ms) as usize;
        if let Some(slot) = acc.get_mut(idx) {
            slot.merge(b);
        }
    }
    acc.into_iter()
        .map(|b| {
            let observed = b.observed_secs() > 0;
            StabilitySlot {
                start_ts: b.ts,
                end_ts: b.ts + step_ms,
                observed,
                state: slot_state(&b),
                uptime_pct: slot_uptime_pct(&b),
                avg_rtt_ms: b.avg_rtt_ms(),
                outage_count: u32::from(b.outage_count),
                offline_ms: u64::from(b.offline_secs) * 1000,
                degraded_ms: u64::from(b.degraded_secs) * 1000,
            }
        })
        .collect()
}

fn aggregate_curve(
    buckets: &[StabilityRollupBucket],
    window_start: i64,
    window_end: i64,
    step_ms: i64,
    gap_break_ms: i64,
) -> Vec<StabilityCurvePoint> {
    if step_ms <= 0 || window_end <= window_start {
        return Vec::new();
    }
    let mut grouped: Vec<StabilityRollupBucket> = Vec::new();
    for b in buckets {
        if b.ts < window_start || b.ts > window_end {
            continue;
        }
        let g_ts = b.ts.div_euclid(step_ms) * step_ms;
        if grouped.last().is_some_and(|g| g.ts == g_ts) {
            if let Some(last) = grouped.last_mut() {
                last.merge(b);
            }
        } else {
            let mut next = StabilityRollupBucket { ts: g_ts, ..Default::default() };
            next.merge(b);
            grouped.push(next);
        }
    }
    // Insert unobserved markers only across sustained multi-step gaps so normal overnight sleep
    // does not shred 7d/30d trends into disconnected islands.
    let mut out = Vec::with_capacity(grouped.len());
    let mut prev_ts: Option<i64> = None;
    for b in grouped {
        if let Some(p) = prev_ts {
            if b.ts - p > gap_break_ms {
                out.push(StabilityCurvePoint {
                    ts: p + (b.ts - p) / 2,
                    observed: false,
                    state: None,
                    avg_rtt_ms: None,
                    p95_rtt_ms: None,
                    loss_pct: 0.0,
                    outage_count: 0,
                });
            }
        }
        prev_ts = Some(b.ts);
        let observed = b.observed_secs() > 0;
        out.push(StabilityCurvePoint {
            ts: b.ts,
            observed,
            state: slot_state(&b),
            avg_rtt_ms: b.avg_rtt_ms(),
            p95_rtt_ms: b.p95_rtt_ms,
            loss_pct: b.loss_pct(),
            outage_count: u32::from(b.outage_count),
        });
    }
    out
}

fn count_unlogged_offline_runs(
    buckets: &[StabilityRollupBucket],
    incidents: &[StabilityIncident],
    window_start: i64,
    window_end: i64,
    bucket_span_ms: i64,
) -> u32 {
    let mut runs: Vec<(i64, i64)> = Vec::new();
    let mut in_run = false;
    for b in buckets {
        if b.ts < window_start || b.ts > window_end {
            continue;
        }
        if b.offline_secs == 0 && b.outage_count == 0 {
            in_run = false;
            continue;
        }
        let end = b.ts.saturating_add(bucket_span_ms);
        if in_run {
            if let Some((_, last_end)) = runs.last_mut().filter(|(_, le)| b.ts <= *le + bucket_span_ms) {
                *last_end = (*last_end).max(end);
                continue;
            }
        }
        runs.push((b.ts, end));
        in_run = true;
    }
    runs.into_iter()
        .filter(|&(start, end)| {
            !incidents.iter().any(|inc| {
                inc.kind == IncidentKind::Offline
                    && inc.started_at <= end
                    && inc.ended_at.unwrap_or(window_end) >= start
            })
        })
        .count() as u32
}

fn compute_summary(
    buckets: &[StabilityRollupBucket],
    incidents: &[StabilityIncident],
    window_start: i64,
    window_end: i64,
    bucket_span_ms: i64,
) -> StabilitySummary {
    let mut online_secs: u64 = 0;
    let mut degraded_secs: u64 = 0;
    let mut offline_secs: u64 = 0;
    let mut current_run_ms: u64 = 0;
    let mut longest_online_ms: u64 = 0;

    for b in buckets {
        if b.ts < window_start || b.ts > window_end {
            continue;
        }
        online_secs = online_secs.saturating_add(u64::from(b.online_secs));
        degraded_secs = degraded_secs.saturating_add(u64::from(b.degraded_secs));
        offline_secs = offline_secs.saturating_add(u64::from(b.offline_secs));
        if b.offline_secs == 0 && b.outage_count == 0 {
            current_run_ms = current_run_ms
                .saturating_add(u64::from(b.online_secs.saturating_add(b.degraded_secs)) * 1000);
            longest_online_ms = longest_online_ms.max(current_run_ms);
        } else {
            longest_online_ms = longest_online_ms.max(current_run_ms);
            current_run_ms = 0;
        }
    }
    let observed_secs = online_secs.saturating_add(degraded_secs).saturating_add(offline_secs);
    let uptime_pct = (observed_secs > 0).then(|| {
        let up = online_secs.saturating_add(degraded_secs);
        ((up as f64 / observed_secs as f64) * 10_000.0).round() / 100.0
    });
    let incident_outages = incidents.iter().filter(|i| i.kind == IncidentKind::Offline).count() as u32;
    let unlogged_outages =
        count_unlogged_offline_runs(buckets, incidents, window_start, window_end, bucket_span_ms);
    let outage_count = incident_outages.saturating_add(unlogged_outages);
    let degraded_count = incidents.iter().filter(|i| i.kind == IncidentKind::Degraded).count() as u32;
    let incident_offline_ms: u64 = incidents
        .iter()
        .filter(|i| i.kind == IncidentKind::Offline)
        .map(|i| i.duration_ms)
        .sum();
    let total_offline_ms = (offline_secs * 1000).max(incident_offline_ms);

    StabilitySummary {
        uptime_pct,
        outage_count,
        degraded_count,
        total_offline_ms,
        total_degraded_ms: degraded_secs * 1000,
        longest_online_ms,
        observed_ms: observed_secs * 1000,
    }
}

pub fn build_report(
    node_id: &str,
    range: &str,
    now_ms: i64,
    persisted: Option<&PersistedNodeStability>,
    minute_buckets: &[HistoryBucket],
) -> StabilityReport {
    let normalized = match range {
        "24h" | "7d" | "30d" | "all" => range,
        _ => "24h",
    };

    let mut all_rollups: Vec<StabilityRollupBucket> = Vec::new();
    if let Some(p) = persisted {
        all_rollups.extend(p.daily.iter().cloned());
        all_rollups.extend(p.hourly.iter().cloned());
        all_rollups.sort_by_key(|b| b.ts);
    }

    let observed_since = all_rollups
        .first()
        .map(|b| b.ts)
        .into_iter()
        .chain(minute_buckets.first().map(|b| b.ts))
        .min();

    let (window_start, bar_step_ms, curve_step_ms, gap_break_ms, bucket_span_ms, source_buckets): (
        i64,
        i64,
        i64,
        i64,
        i64,
        Vec<StabilityRollupBucket>,
    ) = match normalized {
        "24h" => {
            let start = now_ms - DAY_MS;
            let mins: Vec<StabilityRollupBucket> = minute_buckets
                .iter()
                .filter(|b| b.ts >= start && b.ts <= now_ms)
                .map(bucket_from_minute)
                .collect();
            let (span, src) = if mins.is_empty() {
                (HOUR_MS, all_rollups.iter().filter(|b| b.ts >= start).cloned().collect())
            } else {
                (MIN_MS, mins)
            };
            (start, 30 * MIN_MS, 5 * MIN_MS, 30 * MIN_MS, span, src)
        }
        "7d" => (
            now_ms - 7 * DAY_MS,
            3 * HOUR_MS,
            3 * HOUR_MS,
            18 * HOUR_MS,
            HOUR_MS,
            all_rollups.clone(),
        ),
        "30d" => (
            now_ms - 30 * DAY_MS,
            12 * HOUR_MS,
            6 * HOUR_MS,
            DAY_MS,
            HOUR_MS,
            all_rollups.clone(),
        ),
        _ => {
            let start = observed_since
                .unwrap_or(now_ms - DAY_MS)
                .min(now_ms - HOUR_MS);
            let span = (now_ms - start).max(HOUR_MS);
            let bar_step = if span <= 3 * DAY_MS {
                HOUR_MS
            } else if span <= 45 * DAY_MS {
                12 * HOUR_MS
            } else {
                ((span / 90).max(DAY_MS) / DAY_MS) * DAY_MS
            };
            let curve_step = if span <= 3 * DAY_MS {
                3 * HOUR_MS
            } else if span <= 30 * DAY_MS {
                6 * HOUR_MS
            } else {
                DAY_MS
            };
            let gap_break = (curve_step * 6).max(18 * HOUR_MS);
            (start, bar_step, curve_step, gap_break, HOUR_MS, all_rollups.clone())
        }
    };

    let mut incidents: Vec<StabilityIncident> = Vec::new();
    if let Some(p) = persisted {
        for inc in p.incidents.iter().chain(p.open_incident.iter()) {
            let end = inc.ended_at.unwrap_or(now_ms);
            if end >= window_start && inc.started_at <= now_ms {
                incidents.push(inc.clone());
            }
        }
    }
    incidents.sort_by_key(|a| std::cmp::Reverse(a.started_at));

    let summary = compute_summary(&source_buckets, &incidents, window_start, now_ms, bucket_span_ms);
    let status_bars = aggregate_slots(&source_buckets, window_start, now_ms, bar_step_ms);
    let curve = aggregate_curve(&source_buckets, window_start, now_ms, curve_step_ms, gap_break_ms);
    let current_state = persisted
        .and_then(|p| {
            p.open_incident.as_ref().map(|inc| match inc.kind {
                IncidentKind::Offline => NodeState::Offline,
                IncidentKind::Degraded => NodeState::Degraded,
            })
        })
        .or_else(|| persisted.and_then(|p| p.last_state))
        .unwrap_or(NodeState::Online);

    StabilityReport {
        node_id: node_id.to_string(),
        range: normalized.to_string(),
        generated_at: now_ms,
        observed_since,
        current_state,
        summary,
        status_bars,
        curve,
        incidents,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn multi_range_aggregation_computes_uptime_and_breaks_curve_on_gaps() {
        let now = 1_700_000_000_000_i64.div_euclid(HOUR_MS) * HOUR_MS + 10 * DAY_MS;
        let p = PersistedNodeStability {
            hourly: vec![
                StabilityRollupBucket {
                    ts: now - 6 * DAY_MS,
                    online_secs: 3600,
                    samples: 180,
                    rtt_sum_ms: 180.0 * 120.0,
                    rtt_count: 180,
                    p95_rtt_ms: Some(135.0),
                    ..Default::default()
                },
                StabilityRollupBucket {
                    ts: now - 2 * DAY_MS,
                    online_secs: 3000,
                    offline_secs: 600,
                    samples: 180,
                    rtt_sum_ms: 150.0 * 125.0,
                    rtt_count: 150,
                    loss_samples: 30,
                    p95_rtt_ms: Some(140.0),
                    outage_count: 1,
                    ..Default::default()
                },
                StabilityRollupBucket {
                    ts: now - HOUR_MS,
                    online_secs: 3600,
                    samples: 180,
                    rtt_sum_ms: 180.0 * 118.0,
                    rtt_count: 180,
                    p95_rtt_ms: Some(128.0),
                    ..Default::default()
                },
            ],
            incidents: vec![StabilityIncident {
                id: "inc-1".into(),
                kind: IncidentKind::Offline,
                started_at: now - 2 * DAY_MS,
                ended_at: Some(now - 2 * DAY_MS + 600_000),
                duration_ms: 600_000,
                sleep_excluded_ms: 0,
                status: IncidentStatus::Resolved,
                reason_code: "all_ports_timeout".into(),
                reason_summary: "全端口探测超时".into(),
                failed_probes: 40,
                log_snippets: vec!["timeout".into()],
            }],
            last_state: Some(NodeState::Online),
            ..Default::default()
        };

        let r7 = build_report("n1", "7d", now, Some(&p), &[]);
        assert_eq!(r7.summary.outage_count, 1);
        assert_eq!(r7.summary.total_offline_ms, 600_000);
        // 10200 online out of 10800 observed = 94.44%
        assert_eq!(r7.summary.uptime_pct, Some(94.44));
        assert!(r7.curve.iter().any(|pt| !pt.observed), "multi-day gap must emit curve break");
        assert!(r7.status_bars.iter().any(|s| s.state == Some(NodeState::Offline)));

        let r_all = build_report("n1", "all", now, Some(&p), &[]);
        assert_eq!(r_all.incidents.len(), 1);
        assert!(r_all.observed_since == Some(now - 6 * DAY_MS));
    }

    #[test]
    fn v1_history_buckets_backfill_hourly_rollups() {
        let mut hist = HashMap::new();
        hist.insert(
            "n1".to_string(),
            VecDeque::from([
                HistoryBucket {
                    ts: HOUR_MS,
                    avg_rtt_ms: Some(120.0),
                    p95_rtt_ms: Some(130.0),
                    rtt_method: Some("uplink-tcp".into()),
                    loss_pct: 0.0,
                    avg_local_down_bps: 100,
                    avg_vps_down_bps: Some(200),
                    xui_connected: Some(true),
                    samples: 10,
                    ..Default::default()
                },
                HistoryBucket {
                    ts: HOUR_MS + MIN_MS,
                    avg_rtt_ms: None,
                    p95_rtt_ms: None,
                    loss_pct: 100.0,
                    xui_connected: Some(false),
                    samples: 10,
                    ..Default::default()
                },
            ]),
        );
        let rolled = rollup_from_history_buckets(&hist);
        assert_eq!(rolled["n1"].hourly.len(), 1);
        assert_eq!(rolled["n1"].hourly[0].online_secs, 60);
        assert_eq!(rolled["n1"].hourly[0].offline_secs, 60);
        assert_eq!(rolled["n1"].hourly[0].avg_rtt_ms(), Some(120.0));
    }

    #[test]
    fn partial_loss_is_not_red_outage_and_legacy_offline_runs_match_outage_count() {
        let now = 1_700_000_000_000_i64.div_euclid(HOUR_MS) * HOUR_MS + 2 * HOUR_MS;
        let base = now - HOUR_MS;
        let minutes = vec![
            // Legacy 50% partial loss with valid RTT (e.g. single transient miss): must stay online
            HistoryBucket {
                ts: base,
                avg_rtt_ms: Some(1.3),
                p95_rtt_ms: Some(1.3),
                loss_pct: 50.0,
                samples: 2,
                ..Default::default()
            },
            // Contiguous 3-minute full outage without incident log: counts as 1 outage (not 0 or 3)
            HistoryBucket { ts: base + 10 * MIN_MS, loss_pct: 100.0, xui_connected: Some(false), samples: 2, ..Default::default() },
            HistoryBucket { ts: base + 11 * MIN_MS, loss_pct: 100.0, xui_connected: Some(false), samples: 2, ..Default::default() },
            HistoryBucket { ts: base + 12 * MIN_MS, loss_pct: 100.0, xui_connected: Some(false), samples: 2, ..Default::default() },
            HistoryBucket { ts: base + 13 * MIN_MS, avg_rtt_ms: Some(150.0), loss_pct: 0.0, xui_connected: Some(true), samples: 2, ..Default::default() },
        ];

        let mut hist = HashMap::new();
        hist.insert("n1".to_string(), VecDeque::from(minutes.clone()));
        let rolled = rollup_from_history_buckets(&hist);
        assert_eq!(rolled["n1"].hourly[0].outage_count, 1);
        assert_eq!(rolled["n1"].hourly[0].offline_secs, 180);

        let report = build_report("n1", "24h", now, Some(&rolled["n1"]), &minutes);
        assert_eq!(report.summary.outage_count, 1);
        assert_eq!(report.summary.total_offline_ms, 180_000);
        let red_bars = report.status_bars.iter().filter(|s| s.state == Some(NodeState::Offline)).count();
        assert_eq!(red_bars, 1);
    }

    #[test]
    fn seven_day_curve_bridges_overnight_sleep_and_ignores_tiny_degraded_blip() {
        let now = 1_700_000_000_000_i64.div_euclid(HOUR_MS) * HOUR_MS + 2 * DAY_MS;
        let p = PersistedNodeStability {
            hourly: vec![
                StabilityRollupBucket { ts: now - 20 * HOUR_MS, online_secs: 1800, samples: 60, rtt_sum_ms: 11_400.0, rtt_count: 60, p95_rtt_ms: Some(210.0), ..Default::default() },
                // 9-hour overnight laptop sleep gap (<= 18h) -> 7d curve stays continuous
                StabilityRollupBucket { ts: now - 11 * HOUR_MS, online_secs: 1800, samples: 60, rtt_sum_ms: 11_700.0, rtt_count: 60, p95_rtt_ms: Some(220.0), ..Default::default() },
                // 2s degraded blip out of 602s observed (<30s and <10%) -> stays Online, not Degraded
                StabilityRollupBucket { ts: now - HOUR_MS, online_secs: 600, degraded_secs: 2, samples: 60, rtt_sum_ms: 11_500.0, rtt_count: 60, p95_rtt_ms: Some(205.0), ..Default::default() },
            ],
            last_state: Some(NodeState::Online),
            ..Default::default()
        };
        let r7 = build_report("n1", "7d", now, Some(&p), &[]);
        assert!(r7.curve.iter().all(|pt| pt.observed), "9h overnight sleep must not split 7d curve");
        assert!(r7.curve.iter().all(|pt| pt.state == Some(NodeState::Online)));
    }
}
