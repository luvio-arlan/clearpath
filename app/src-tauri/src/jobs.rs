use crate::carrier_probe;
use crate::demo;
use crate::ip_care;
use crate::local_probe;
use crate::mihomo;
use crate::models::{
    AuditReport, AuditStatusEvent, CarrierQualitySnapshot, IpCareNodeState, IpCareStatusEvent,
    LeakCheckResult,
};
use crate::ssh_audit;
use crate::state::{self, CockpitState};
use crate::storage;
use std::sync::Arc;
use std::time::{Duration, Instant};
use crate::desktop::ServiceEmitter;
use tauri::{AppHandle};
use tauri_plugin_notification::NotificationExt;

const IP_CARE_HISTORY_MAX: usize = 30;
pub(crate) const IP_CARE_DAILY_INTERVAL_MS: i64 = 24 * 60 * 60 * 1000;
const LEAK_FRESH_MS: i64 = 5 * 60 * 1000;
const AUTO_LEAK_RETRY_COOLDOWN: Duration = Duration::from_secs(30);

pub async fn poll_carriers_once(
    app: &AppHandle,
    state: &CockpitState,
    skip_if_busy: bool,
) -> Option<CarrierQualitySnapshot> {
    poll_carriers_for_node(app, state, None, skip_if_busy)
        .await
        .ok()
        .flatten()
}

fn resolve_carrier_target(
    nodes: &[crate::models::NodeConfig],
    active_id: Option<&str>,
    requested_id: Option<&str>,
) -> Result<Option<crate::models::NodeConfig>, String> {
    if let Some(req_id) = requested_id {
        let found = nodes
            .iter()
            .find(|n| n.id == req_id)
            .cloned()
            .ok_or_else(|| format!("未找到节点：{req_id}"))?;
        return Ok(Some(found));
    }
    Ok(match active_id {
        Some(id) => nodes.iter().find(|n| n.id == id).cloned(),
        None => nodes.first().cloned(),
    })
}

pub async fn poll_carriers_for_node(
    app: &AppHandle,
    state: &CockpitState,
    node_id: Option<&str>,
    skip_if_busy: bool,
) -> Result<Option<CarrierQualitySnapshot>, String> {
    let _guard = if skip_if_busy {
        match state.carrier_lock.try_lock() {
            Ok(g) => g,
            Err(_) => return Ok(state.latest_carrier_quality.read().await.clone()),
        }
    } else {
        state.carrier_lock.lock().await
    };

    let settings = state.settings.read().await.clone();
    let target_node = {
        let nodes = state.nodes.read().await;
        let active_id = state.active_node_id.read().await;
        resolve_carrier_target(&nodes, active_id.as_deref(), node_id)?
    };

    let snapshot = if (settings.demo_mode && node_id.is_none()) || target_node.is_none() {
        let tick = *state.demo_tick.read().await;
        carrier_probe::build_demo_carrier_quality(tick)
    } else {
        let Some(node) = target_node else {
            return Ok(None);
        };
        let probed = carrier_probe::probe_node_carriers(&node).await;
        let now_ms = crate::clock::now_ms();
        match probed {
            Ok(readings) => {
                let (snap, persist_map) = {
                    let mut store = state.carrier_history.write().await;
                    let snap = store.record_batch(&node.id, now_ms, &readings);
                    let persist = store
                        .take_persist_snapshot()
                        .map(|map| (storage::CARRIER_SAVE.bump(), map));
                    (snap, persist)
                };
                if let Some((gen, map)) = persist_map {
                    let res = tokio::task::spawn_blocking(move || {
                        storage::CARRIER_SAVE.save_if_latest(gen, || storage::save_carrier_history(&map))
                    })
                    .await;
                    match res {
                        Ok(Ok(())) => {}
                        Ok(Err(e)) => {
                            state.carrier_history.write().await.mark_dirty();
                            storage::log::record("warn", &format!("save_carrier_history: {e}"));
                        }
                        Err(e) => {
                            state.carrier_history.write().await.mark_dirty();
                            storage::log::record("warn", &format!("save_carrier_history join: {e}"));
                        }
                    }
                }
                snap
            }
            Err(err) => {
                storage::log::record("warn", &format!("carrier probe: {err}"));
                let store = state.carrier_history.read().await;
                store.build_snapshot(&node.id, now_ms, Some(err))
            }
        }
    };

    let still_target = {
        let demo_now = state.settings.read().await.demo_mode;
        let active = state.active_node_id.read().await;
        if snapshot.node_id == demo::DEMO_NODE_ID {
            demo_now || active.is_none()
        } else {
            !demo_now && active.as_deref() == Some(snapshot.node_id.as_str())
        }
    };
    if still_target {
        let mut latest = state.latest_carrier_quality.write().await;
        *latest = Some(snapshot.clone());
        state::emit_to_visible_windows(app, "cockpit://carrier-quality-updated", &snapshot);
        return Ok(Some(snapshot));
    }
    if node_id.is_some() {
        return Ok(Some(snapshot));
    }
    Ok(state.latest_carrier_quality.read().await.clone())
}

pub async fn run_audit_once(
    app: &AppHandle,
    state: &CockpitState,
    node_id: Option<String>,
    is_auto: bool,
) -> Result<Option<AuditReport>, String> {
    let _guard = state.audit_lock.lock().await;
    let settings = state.settings.read().await.clone();
    let explicit_node_id = node_id.is_some();
    let (nodes_empty, target) = {
        let nodes = state.nodes.read().await;
        let active_id = state.active_node_id.read().await;
        let id = node_id.or_else(|| active_id.clone());
        let found = id.and_then(|i| nodes.iter().find(|n| n.id == i).cloned());
        (nodes.is_empty(), found)
    };

    if settings.demo_mode || (!explicit_node_id && nodes_empty) {
        if is_auto && state.latest_audit.read().await.is_some() {
            return Ok(state.latest_audit.read().await.clone());
        }
        let report = demo::build_demo_audit_report();
        {
            let mut cache = state.latest_audit.write().await;
            *cache = Some(report.clone());
        }
        let _ = app.broadcast("cockpit://audit-updated", Some(&report));
        return Ok(Some(report));
    }

    let Some(node) = target else {
        return Ok(None);
    };

    if is_auto {
        let cached = state.audit_reports.read().await.get(&node.id).cloned();
        if let Some(existing) = cached {
            if existing.error.is_none() && !existing.items.is_empty() {
                let still_active = state
                    .active_node_id
                    .read()
                    .await
                    .as_deref()
                    .is_none_or(|id| id == node.id);
                if still_active {
                    let mut cache = state.latest_audit.write().await;
                    if cache.as_ref().map(|r| r.node_id.as_str()) != Some(node.id.as_str()) {
                        *cache = Some(existing.clone());
                        let _ = app.broadcast("cockpit://audit-updated", Some(&existing));
                    }
                }
                return Ok(Some(existing));
            }
        }
        let first_attempt = state
            .auto_audited_nodes
            .lock()
            .await
            .insert(node.id.clone());
        if !first_attempt {
            return Ok(None);
        }
    }

    let _ = app.broadcast(
        "cockpit://audit-status",
        &AuditStatusEvent {
            running: true,
            auto_triggered: is_auto,
            node_id: Some(node.id.clone()),
        },
    );

    let host = node.host.clone();
    let client_pq = tokio::task::spawn_blocking(move || crate::subscription::reality_pq::scan_host(&host))
        .await
        .unwrap_or_default();
    let report = ssh_audit::run_ssh_audit(&node, client_pq).await;
    if let Some(err) = &report.error {
        storage::log::record("warn", &format!("ssh audit: {err}"));
    }

    let _ = app.broadcast(
        "cockpit://audit-status",
        &AuditStatusEvent {
            running: false,
            auto_triggered: is_auto,
            node_id: Some(node.id.clone()),
        },
    );

    if report.error.is_none() && !report.items.is_empty() {
        let persist_job = {
            let nodes = state.nodes.read().await;
            if nodes.iter().any(|n| n.id == node.id) {
                let mut map = state.audit_reports.write().await;
                map.insert(node.id.clone(), report.clone());
                Some((storage::AUDIT_SAVE.bump(), map.clone()))
            } else {
                None
            }
        };
        if let Some((gen, persist_map)) = persist_job {
            tokio::task::spawn_blocking(move || {
                storage::log::warn_on_err(
                    "save_audit_reports",
                    storage::AUDIT_SAVE.save_if_latest(gen, || storage::save_audit_reports(&persist_map)),
                );
            });
        }
    }

    let still_active = {
        let demo_now = state.settings.read().await.demo_mode;
        let active = state.active_node_id.read().await;
        !demo_now && active.as_deref() == Some(node.id.as_str())
    };
    if still_active {
        let should_surface = !is_auto
            || report.error.is_none()
            || state.latest_audit.read().await.is_none();
        if should_surface {
            let mut cache = state.latest_audit.write().await;
            *cache = Some(report.clone());
            let _ = app.broadcast("cockpit://audit-updated", Some(&report));
        }
    }

    Ok(Some(report))
}

pub fn spawn_auto_audit_if_needed(
    app: AppHandle,
    state: Arc<CockpitState>,
    node_id: Option<String>,
    delay_secs: u64,
) {
    tauri::async_runtime::spawn(async move {
        if delay_secs > 0 {
            tokio::time::sleep(Duration::from_secs(delay_secs)).await;
        }
        let _ = run_audit_once(&app, &state, node_id, true).await;
    });
}

pub async fn run_ip_care_once(
    app: &AppHandle,
    state: &CockpitState,
    node_id: Option<String>,
    is_auto: bool,
) -> Result<Option<IpCareNodeState>, String> {
    let _guard = state.ip_care_lock.lock().await;
    let settings = state.settings.read().await;
    if settings.demo_mode {
        if is_auto {
            return Ok(None);
        }
        let demo_state = demo::build_demo_ip_care_state();
        *state.latest_ip_care.write().await = Some(demo_state.clone());
        let _ = app.broadcast("cockpit://ip-care-updated", Some(&demo_state));
        return Ok(Some(demo_state));
    }
    drop(settings);
    let target = {
        let nodes = state.nodes.read().await;
        let active_id = state.active_node_id.read().await;
        if is_auto && node_id.is_some() && node_id != *active_id {
            return Ok(None);
        }
        let id = node_id.or_else(|| active_id.clone());
        id.and_then(|i| nodes.iter().find(|n| n.id == i).cloned())
    };

    let node = target.ok_or_else(|| "未找到目标节点".to_string())?;
    let existing = state.ip_care_store.read().await.get(&node.id).cloned();

    if is_auto && !ip_care_due(existing.as_ref(), crate::clock::now_ms()) {
        return Ok(existing);
    }

    let keys = tokio::task::spawn_blocking(storage::load_intel_keys)
        .await.map_err(|e| e.to_string())?;
    let _ = app.broadcast(
        "cockpit://ip-care-status",
        &IpCareStatusEvent {
            running: true,
            auto_triggered: is_auto,
            node_id: Some(node.id.clone()),
        },
    );

    let prev_point = existing.as_ref().and_then(|s| s.history.last());

    let report = ip_care::run_ip_care_check(&node, &keys, prev_point).await;
    if let Some(err) = &report.error {
        storage::log::record("warn", &format!("ip care: {err}"));
    }

    let _ = app.broadcast(
        "cockpit://ip-care-status",
        &IpCareStatusEvent {
            running: false,
            auto_triggered: is_auto,
            node_id: Some(node.id.clone()),
        },
    );

    let (gen, snapshot, updated_node_state) = {
        let nodes = state.nodes.read().await;
        if !nodes.iter().any(|n| n.id == node.id) {
            return Ok(None);
        }
        let mut store = state.ip_care_store.write().await;
        let entry = store.entry(node.id.clone()).or_default();
        if report.error.is_none() {
            entry.history.push(ip_care::to_history_point(&report));
            if entry.history.len() > IP_CARE_HISTORY_MAX {
                let excess = entry.history.len() - IP_CARE_HISTORY_MAX;
                entry.history.drain(0..excess);
            }
        }
        entry.latest = Some(report.clone());
        let cloned_entry = entry.clone();
        let snapshot = store.clone();
        let gen = storage::IP_CARE_SAVE.bump();
        (gen, snapshot, cloned_entry)
    };
    tokio::task::spawn_blocking(move || {
        storage::IP_CARE_SAVE.save_if_latest(gen, || storage::save_ip_care_store(&snapshot))
    })
    .await
    .map_err(|e| e.to_string())??;
    let settings = state.settings.read().await;
    if settings.demo_mode {
        return Ok(Some(updated_node_state));
    }
    let Some(_target) = state::active_ip_care_target(&state.active_node_id, &node.id).await else {
        return Ok(Some(updated_node_state));
    };
    *state.latest_ip_care.write().await = Some(updated_node_state.clone());
    let _ = app.broadcast("cockpit://ip-care-updated", Some(&updated_node_state));

    let has_critical = report.google_radar.status == "cn_locked" || report.dnsbl_listed > 0;
    let should_notify = if is_auto {
        !report.drift_alerts.is_empty()
    } else {
        !report.drift_alerts.is_empty() || has_critical
    };
    if should_notify {
        let body = if !report.drift_alerts.is_empty() {
            format!("{}：{}", node.name, report.drift_alerts.join("；"))
        } else if report.google_radar.status == "cn_locked" {
            format!("{} 检测到 Google 地区判定为 CN，请及时处置", node.name)
        } else {
            format!("{} 命中 {} 项 DNSBL 黑名单", node.name, report.dnsbl_listed)
        };
        let _ = app
            .notification()
            .builder()
            .title("Clearpath IP 养护预警")
            .body(body)
            .show();
    }

    Ok(Some(updated_node_state))
}

pub fn spawn_auto_ip_care_if_needed(
    app: AppHandle,
    state: Arc<CockpitState>,
    node_id: Option<String>,
    delay_secs: u64,
) {
    tauri::async_runtime::spawn(async move {
        if delay_secs > 0 {
            tokio::time::sleep(Duration::from_secs(delay_secs)).await;
        }
        let _ = run_ip_care_once(&app, &state, node_id, true).await;
    });
}

pub(crate) fn leak_result_fresh(
    leak: Option<&LeakCheckResult>,
    expected_node: Option<&str>,
    now_ms: i64,
) -> bool {
    let Some(r) = leak else {
        return false;
    };
    if r.node_id.as_deref() != expected_node || r.exit_ipv4.is_none() || r.ipv6_leak.is_none() {
        return false;
    }
    crate::clock::parse(&r.checked_at)
        .is_some_and(|dt| crate::clock::is_fresh(now_ms, crate::clock::millis(dt), LEAK_FRESH_MS))
}

pub async fn apply_leak_result(
    app: &AppHandle,
    state: &CockpitState,
    result: LeakCheckResult,
    started_demo: bool,
    target_node_id: Option<&str>,
    epoch: u64,
) -> bool {
    let still_applicable = {
        let demo_now = state.settings.read().await.demo_mode;
        let active_now = state.active_node_id.read().await;
        state.engine.net_epoch() == epoch
            && demo_now == started_demo
            && (demo_now || active_now.as_deref() == target_node_id)
    };
    if !still_applicable {
        return false;
    }
    {
        let mut latest = state.latest_leak.write().await;
        if state.engine.net_epoch() != epoch {
            return false;
        }
        *latest = Some(result.clone());
        let _ = app.broadcast("cockpit://leak-updated", Some(&result));
    }
    let patched = {
        let mut snap_guard = state.latest_snapshot.write().await;
        let expected_snap_node = target_node_id.unwrap_or(demo::DEMO_NODE_ID);
        snap_guard
            .as_mut()
            .filter(|s| s.node_id == expected_snap_node && state.engine.net_epoch() == epoch)
            .map(|snap| {
                snap.local_shield.apply_exit(&result);
                if result.dns_leak.is_some() {
                    snap.local_shield.dns_leak = result.dns_leak;
                    snap.local_shield.dns_summary = result.dns_summary.clone();
                }
                snap.clone()
            })
    };
    if let Some(snap) = patched {
        state::emit_to_visible_windows(app, "cockpit://telemetry", &snap);
    }
    true
}

pub async fn run_leak_check_once(
    app: &AppHandle,
    state: &CockpitState,
    is_auto: bool,
) -> Option<LeakCheckResult> {
    let _guard = if is_auto {
        match state.leak_lock.try_lock() {
            Ok(g) => g,
            Err(_) => return None,
        }
    } else {
        state.leak_lock.lock().await
    };

    state.engine.wait_settled(crate::engine::SETTLE_LIMIT).await;
    let (started_demo, target_node_id, host) = {
        let demo = state.settings.read().await.demo_mode;
        let nodes = state.nodes.read().await;
        let active_id = state.active_node_id.read().await;
        let found = if demo {
            None
        } else {
            active_id
                .as_deref()
                .and_then(|id| nodes.iter().find(|n| n.id == id))
        };
        match found {
            Some(node) => (demo, Some(node.id.clone()), Some(node.host.clone())),
            None => (demo, None, None),
        }
    };

    if is_auto {
        if started_demo && !state.nodes.read().await.is_empty() {
            return None;
        }
        let now_ms = crate::clock::now_ms();
        if leak_result_fresh(
            state.latest_leak.read().await.as_ref(),
            target_node_id.as_deref(),
            now_ms,
        ) {
            return None;
        }
        if state
            .last_auto_leak_at
            .read()
            .await
            .is_some_and(|at| at.elapsed() < AUTO_LEAK_RETRY_COOLDOWN)
        {
            return None;
        }
        let shield = mihomo::probe_local_shield(false, false).await;
        if !shield.mihomo_connected || shield.mode.eq_ignore_ascii_case("direct") {
            return None;
        }
        *state.last_auto_leak_at.write().await = Some(Instant::now());
    }

    let epoch = state.engine.net_epoch();
    let result = local_probe::run_leak_check(target_node_id.as_deref(), host.as_deref()).await;
    if !is_auto || result.exit_ipv4.is_some() {
        apply_leak_result(
            app,
            state,
            result.clone(),
            started_demo,
            target_node_id.as_deref(),
            epoch,
        )
        .await;
    }
    Some(result)
}

pub fn spawn_auto_leak_check_if_needed(app: AppHandle, state: Arc<CockpitState>, delay_secs: u64) {
    tauri::async_runtime::spawn(async move {
        if delay_secs > 0 {
            tokio::time::sleep(Duration::from_secs(delay_secs)).await;
        }
        let _ = run_leak_check_once(&app, &state, true).await;
    });
}

pub(crate) fn ip_care_due(state: Option<&IpCareNodeState>, now: i64) -> bool {
    state.and_then(|s| s.latest.as_ref()).is_none_or(|r| {
        !crate::clock::is_fresh(now, r.checked_at_ms, IP_CARE_DAILY_INTERVAL_MS)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exit_updates_replace_all_ipv6_details_without_changing_dns() {
        let mut shield = crate::models::LocalShieldStatus {
            dns_leak: Some(false),
            ..Default::default()
        };
        let result = LeakCheckResult {
            ipv6_leak: Some(false),
            ipv6_status: Some("proxy_ipv6".into()),
            exit_ipv6: Some("2001:db8::1".into()),
            ipv6_summary: Some("observed".into()),
            ..Default::default()
        };
        shield.apply_exit(&result);
        assert_eq!(shield.ipv6_leak, Some(false));
        assert_eq!(shield.ipv6_status, result.ipv6_status);
        assert_eq!(shield.exit_ipv6, result.exit_ipv6);
        assert_eq!(shield.ipv6_summary, result.ipv6_summary);
        shield.apply_exit(&LeakCheckResult::default());
        assert!(shield.ipv6_status.is_none() && shield.exit_ipv6.is_none() && shield.ipv6_summary.is_none());
        assert_eq!(shield.dns_leak, Some(false));
    }

    #[test]
    fn daily_patrol_does_not_repeat_failed_first_check() {
        let checked = IpCareNodeState {
            latest: Some(crate::models::IpCareReport {
                checked_at_ms: 1000,
                error: Some("DNS unavailable".into()),
                ..Default::default()
            }),
            ..Default::default()
        };
        assert!(ip_care_due(None, 1000));
        assert!(ip_care_due(Some(&checked), 999));
        assert!(!ip_care_due(Some(&checked), 6000));
        assert!(ip_care_due(Some(&checked), 1000 + IP_CARE_DAILY_INTERVAL_MS));
    }

    #[test]
    fn leak_freshness_requires_matching_node_valid_result_and_ttl() {
        let now = crate::clock::now_ms();
        let fresh = LeakCheckResult::from_exit(
            Some("n1".into()),
            Some("203.0.113.10".into()),
            Some(false),
            Some(true),
            crate::clock::rfc3339(crate::clock::from_ms(now).unwrap()),
        );
        assert!(!leak_result_fresh(Some(&fresh), Some("n1"), now - 1));
        assert!(leak_result_fresh(Some(&fresh), Some("n1"), now));
        assert!(!leak_result_fresh(Some(&fresh), Some("n2"), now));
        assert!(!leak_result_fresh(Some(&fresh), Some("n1"), now + LEAK_FRESH_MS + 1));
        assert!(!leak_result_fresh(
            Some(&LeakCheckResult { exit_ipv4: None, ipv6_leak: None, ..fresh }),
            Some("n1"),
            now
        ));
        assert!(!leak_result_fresh(None, Some("n1"), now));
    }

    #[test]
    fn resolve_carrier_target_prefers_explicit_node_and_rejects_missing() {
        let mk = |id: &str| -> crate::models::NodeConfig {
            serde_json::from_value(serde_json::json!({ "id": id, "host": "192.0.2.1" })).unwrap()
        };
        let nodes = [mk("n1"), mk("n2")];
        assert_eq!(
            resolve_carrier_target(&nodes, Some("n1"), Some("n2")).unwrap().map(|n| n.id),
            Some("n2".into())
        );
        assert_eq!(
            resolve_carrier_target(&nodes, Some("n1"), None).unwrap().map(|n| n.id),
            Some("n1".into())
        );
        assert_eq!(
            resolve_carrier_target(&nodes, None, None).unwrap().map(|n| n.id),
            Some("n1".into())
        );
        assert!(resolve_carrier_target(&nodes, Some("n1"), Some("missing")).is_err());
    }
}
