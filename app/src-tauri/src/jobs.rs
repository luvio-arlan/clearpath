use crate::carrier_probe;
use crate::demo;
use crate::ip_care;
use crate::models::{AuditReport, AuditStatusEvent, CarrierQualitySnapshot, IpCareNodeState, IpCareStatusEvent};
use crate::ssh_audit;
use crate::state::{self, CockpitState};
use crate::storage;
use chrono::Utc;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;

const IP_CARE_HISTORY_MAX: usize = 30;
pub(crate) const IP_CARE_DAILY_INTERVAL_MS: i64 = 24 * 60 * 60 * 1000;

pub async fn poll_carriers_once(
    app: &AppHandle,
    state: &CockpitState,
    skip_if_busy: bool,
) -> Option<CarrierQualitySnapshot> {
    let _guard = if skip_if_busy {
        match state.carrier_lock.try_lock() {
            Ok(g) => g,
            Err(_) => return state.latest_carrier_quality.read().await.clone(),
        }
    } else {
        state.carrier_lock.lock().await
    };

    let settings = state.settings.read().await.clone();
    let active_node = {
        let nodes = state.nodes.read().await;
        let active_id = state.active_node_id.read().await;
        match active_id.as_deref() {
            Some(id) => nodes.iter().find(|n| n.id == id).cloned(),
            None => nodes.first().cloned(),
        }
    };

    let snapshot = if settings.demo_mode || active_node.is_none() {
        let tick = *state.demo_tick.read().await;
        carrier_probe::build_demo_carrier_quality(tick)
    } else {
        let node = active_node?;
        let probed = carrier_probe::probe_node_carriers(&node).await;
        let now_ms = Utc::now().timestamp_millis();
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
    if !still_target {
        return state.latest_carrier_quality.read().await.clone();
    }
    {
        let mut latest = state.latest_carrier_quality.write().await;
        *latest = Some(snapshot.clone());
    }
    state::emit_to_visible_windows(app, "cockpit://carrier-quality-updated", &snapshot);
    Some(snapshot)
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
        let _ = app.emit("cockpit://audit-updated", Some(&report));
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
                        let _ = app.emit("cockpit://audit-updated", Some(&existing));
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

    let _ = app.emit(
        "cockpit://audit-status",
        &AuditStatusEvent {
            running: true,
            auto_triggered: is_auto,
            node_id: Some(node.id.clone()),
        },
    );

    let report = ssh_audit::run_ssh_audit(&node).await;
    if let Some(err) = &report.error {
        storage::log::record("warn", &format!("ssh audit: {err}"));
    }

    let _ = app.emit(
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
            let _ = app.emit("cockpit://audit-updated", Some(&report));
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
        let _ = app.emit("cockpit://ip-care-updated", Some(&demo_state));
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

    if is_auto && !ip_care_due(existing.as_ref(), Utc::now().timestamp_millis()) {
        return Ok(existing);
    }

    let keys = tokio::task::spawn_blocking(storage::load_intel_keys)
        .await.map_err(|e| e.to_string())?;
    let _ = app.emit(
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

    let _ = app.emit(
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
    let _ = app.emit("cockpit://ip-care-updated", Some(&updated_node_state));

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

pub(crate) fn ip_care_due(state: Option<&IpCareNodeState>, now: i64) -> bool {
    state.and_then(|s| s.latest.as_ref()).is_none_or(|r| {
        now.saturating_sub(r.checked_at_ms) >= IP_CARE_DAILY_INTERVAL_MS
    })
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert!(!ip_care_due(Some(&checked), 6000));
        assert!(ip_care_due(Some(&checked), 1000 + IP_CARE_DAILY_INTERVAL_MS));
    }
}
