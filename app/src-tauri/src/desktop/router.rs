//! The caller identity comes from the native webview, never a JSON argument.
use crate::commands;
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{
    value::{to_raw_value, RawValue},
    Value,
};
use tauri::{AppHandle, Manager};

pub(super) type Reply = Result<Box<RawValue>, String>;

fn arg<T: DeserializeOwned>(args: &mut Value, key: &str) -> Result<T, String> {
    serde_json::from_value(args.get_mut(key).map_or(Value::Null, Value::take)).map_err(|_| format!("参数格式错误 {key}"))
}

fn encode(value: impl Serialize) -> Reply {
    to_raw_value(&value).map_err(|_| "响应序列化失败".into())
}

// A panel can display quota and switch lines. It does not edit server credentials.
pub(super) fn panel_nodes(nodes: &[crate::models::NodeConfig]) -> Vec<Value> {
    nodes
        .iter()
        .map(|n| {
            serde_json::json!({
                "id":n.id, "name":n.name, "city":n.city, "flag":n.flag, "ispTag":n.isp_tag,
                "host":n.host, "vlessPort":n.vless_port, "monthlyTotalGb":n.monthly_total_gb,
                "resetDay":n.reset_day, "source":n.source, "hasSubscription":n.sub_url.as_ref().is_some_and(|s| !s.is_empty()),
                "panelUrl":"", "panelConfigured":!n.panel_url.trim().is_empty(), "createdAt":n.created_at,
                "sshPort":0, "sshUser":""
            })
        })
        .collect()
}

pub(super) fn panel_snapshot(snapshot: &mut crate::models::TelemetrySnapshot) {
    for client in &mut snapshot.clients {
        client.email.clear();
        client.sub_id = None;
        client.sub_url = None;
    }
}

fn snapshot_reply(main: bool, mut snapshot: Option<crate::models::TelemetrySnapshot>) -> Reply {
    if !main {
        if let Some(s) = &mut snapshot {
            panel_snapshot(s);
        }
    }
    encode(snapshot)
}

// Deny by default. Keep the panel's quick actions, but never expose imports,
// secrets, updater commands or unrelated settings through that surface.
fn panel_allowed(name: &str, args: &Value) -> bool {
    match name {
        "list_nodes"
        | "get_settings"
        | "get_active_node_id"
        | "get_latest_telemetry"
        | "copy_active_subscription"
        | "get_platform_info"
        | "get_cached_release"
        | "get_live_traffic_history"
        | "record_ui_error"
        | "set_active_node"
        | "probe_ai_endpoints_cmd"
        | "run_leak_check_cmd"
        | "engine_status"
        | "engine_install_helper"
        | "engine_stop"
        | "engine_set_mode"
        | "proxy_catalog"
        | "proxy_select"
        | "proxy_test"
        | "quit_app" => true,
        "update_settings" => args["patch"]
            .as_object()
            .is_some_and(|obj| obj.keys().all(|key| matches!(key.as_str(), "theme" | "trayDisplay"))),
        "engine_start" => args["profileId"].is_null(),
        "trigger_refresh" => args["forceClients"].as_bool() == Some(false),
        _ => false,
    }
}

pub(super) async fn dispatch(app: &AppHandle, main: bool, name: &str, mut args: Value) -> Reply {
    if !main && !panel_allowed(name, &args) {
        return Err("仅可在主窗口操作".into());
    }
    match name {
        "list_nodes" => {
            let nodes = commands::list_nodes(app.state()).await?;
            if main {
                encode(nodes)
            } else {
                encode(panel_nodes(&nodes))
            }
        }
        "copy_active_subscription" => encode(commands::copy_active_subscription(arg(&mut args, "nodeId")?, app.state()).await?),
        "get_recent_logs" => encode(commands::get_recent_logs(arg(&mut args, "limit")?).await?),
        "record_ui_error" => encode(commands::record_ui_error(
            arg(&mut args, "scope")?,
            arg(&mut args, "message")?,
        )?),
        "get_active_node_id" => encode(commands::get_active_node_id(app.state()).await?),
        "set_active_node" => encode(commands::set_active_node(arg(&mut args, "nodeId")?, app.clone(), app.state()).await?),
        "detect_current_exit_node" => encode(commands::detect_current_exit_node(app.state()).await?),
        "upsert_node" => encode(commands::upsert_node(arg(&mut args, "payload")?, app.clone(), app.state()).await?),
        "delete_node" => encode(commands::delete_node(arg(&mut args, "nodeId")?, app.clone(), app.state()).await?),
        "reorder_nodes" => encode(commands::reorder_nodes(arg(&mut args, "nodeIds")?, app.state()).await?),
        "rename_node" => encode(commands::rename_node(arg(&mut args, "nodeId")?, arg(&mut args, "name")?, app.state()).await?),
        "get_latest_telemetry" if main && args["proxyOnly"] == true => {
            let state = app.state::<std::sync::Arc<crate::state::CockpitState>>();
            let cache = state.latest_snapshot.read().await;
            encode(cache.as_ref().map(super::ProxySnapshot::from))
        }
        "get_latest_telemetry" => snapshot_reply(main, commands::get_latest_telemetry(app.state()).await?),
        // The session applies the change in receive order, before dispatch.
        "pause_telemetry" => encode(()),
        "get_live_traffic_history" => encode(commands::get_live_traffic_history()),
        "get_cached_diagnostics" => encode(commands::get_cached_diagnostics(app.state()).await?),
        "get_history_24h" => encode(commands::get_history_24h(arg(&mut args, "nodeId")?, app.state()).await?),
        "get_stability_report" => {
            encode(commands::get_stability_report(arg(&mut args, "nodeId")?, arg(&mut args, "range")?, app.state()).await?)
        }
        "trigger_refresh" => snapshot_reply(
            main,
            commands::trigger_refresh(app.clone(), arg(&mut args, "forceClients")?, app.state()).await?,
        ),
        "probe_ai_endpoints_cmd" => encode(commands::probe_ai_endpoints_cmd(app.clone(), app.state()).await?),
        "probe_carrier_quality_cmd" => encode(commands::probe_carrier_quality_cmd(app.clone(), app.state()).await?),
        "run_leak_check_cmd" => encode(commands::run_leak_check_cmd(app.clone(), app.state()).await?),
        "probe_exit_profile_cmd" => {
            encode(commands::probe_exit_profile_cmd(arg(&mut args, "force")?, app.clone(), app.state()).await?)
        }
        "run_ssh_audit_cmd" => encode(commands::run_ssh_audit_cmd(arg(&mut args, "nodeId")?, app.clone(), app.state()).await?),
        "run_ip_care_cmd" => encode(commands::run_ip_care_cmd(arg(&mut args, "nodeId")?, app.clone(), app.state()).await?),
        "get_intel_keys_status" => encode(commands::get_intel_keys_status().await?),
        "save_intel_keys" => encode(commands::save_intel_keys(arg(&mut args, "patch")?).await?),
        "run_local_wifi_diag_cmd" => {
            encode(commands::run_local_wifi_diag_cmd(arg(&mut args, "includeSpeedTest")?, app.clone(), app.state()).await?)
        }
        "run_wifi_safe_fix_cmd" => {
            encode(commands::run_wifi_safe_fix_cmd(arg(&mut args, "action")?, app.clone(), app.state()).await?)
        }
        "get_platform_info" => encode(commands::get_platform_info()),
        "get_settings" => encode(commands::get_settings(app.clone(), app.state()).await?),
        "update_settings" => encode(commands::update_settings(arg(&mut args, "patch")?, app.clone(), app.state()).await?),
        "check_github_release_cmd" => encode(commands::check_github_release_cmd(arg(&mut args, "automatic")?).await?),
        "get_cached_release" => encode(commands::get_cached_release()),
        "prepare_for_update" => encode(commands::prepare_for_update(app.state()).await?),
        "quit_app" => {
            commands::quit_app(app.clone());
            encode(())
        }
        "list_subscriptions" => encode(commands::list_subscriptions(app.state()).await?),
        "import_subscription" => encode(commands::import_subscription(arg(&mut args, "request")?, app.state()).await?),
        "refresh_subscription" => {
            encode(commands::refresh_subscription(arg(&mut args, "profileId")?, app.clone(), app.state()).await?)
        }
        "update_subscription_quota" => {
            encode(commands::update_subscription_quota(arg(&mut args, "request")?, app.clone(), app.state()).await?)
        }
        "delete_subscription" => {
            encode(commands::delete_subscription(arg(&mut args, "profileId")?, app.clone(), app.state()).await?)
        }
        "import_subscription_nodes" => {
            encode(commands::import_subscription_nodes(arg(&mut args, "request")?, app.clone(), app.state()).await?)
        }
        "get_custom_config" => encode(commands::get_custom_config().await?),
        "save_custom_config" => encode(
            commands::save_custom_config(
                arg(&mut args, "config")?,
                arg(&mut args, "expected")?,
                app.clone(),
                app.state(),
            )
            .await?,
        ),
        "compose_clash_config" => {
            encode(commands::compose_clash_config(arg(&mut args, "profileId")?, arg(&mut args, "config")?).await?)
        }
        "export_clash_config" => encode(commands::export_clash_config(arg(&mut args, "request")?, app.clone(), app.state()).await?),
        "engine_status" => encode(commands::engine_status(app.clone(), app.state()).await?),
        "engine_install_helper" => encode(commands::engine_install_helper(app.clone(), app.state()).await?),
        "engine_uninstall_helper" => encode(commands::engine_uninstall_helper(app.clone(), app.state()).await?),
        "engine_start" => encode(commands::engine_start(arg(&mut args, "profileId")?, app.clone(), app.state()).await?),
        "engine_stop" => encode(commands::engine_stop(app.clone(), app.state()).await?),
        "engine_set_mode" => encode(commands::engine_set_mode(arg(&mut args, "mode")?, app.clone(), app.state()).await?),
        "engine_set_tun" => encode(commands::engine_set_tun(arg(&mut args, "enabled")?, app.clone(), app.state()).await?),
        "engine_set_system_proxy" => {
            encode(commands::engine_set_system_proxy(arg(&mut args, "enabled")?, app.clone(), app.state()).await?)
        }
        "proxy_catalog" => encode(commands::proxy_catalog().await?),
        "proxy_select" => {
            encode(commands::proxy_select(arg(&mut args, "group")?, arg(&mut args, "name")?, app.clone(), app.state()).await?)
        }
        "proxy_test" => encode(commands::proxy_test(arg(&mut args, "group")?).await?),
        "proxy_rules" => encode(commands::proxy_rules().await?),
        "trace_route" => encode(commands::trace_route(arg(&mut args, "host")?).await?),
        "update_geo_data" => encode(commands::update_geo_data().await?),
        "take_deep_link_import" => encode(commands::take_deep_link_import().await?),
        "webdav_status" => encode(commands::webdav_status().await?),
        "webdav_save" => encode(
            commands::webdav_save(
                arg(&mut args, "url")?,
                arg(&mut args, "username")?,
                arg(&mut args, "password")?,
            )
            .await?,
        ),
        "webdav_backup" => encode(commands::webdav_backup(arg(&mut args, "passphrase")?).await?),
        "webdav_restore" => encode(
            commands::webdav_restore(
                arg(&mut args, "source")?,
                arg(&mut args, "passphrase")?,
                app.clone(),
                app.state(),
            )
            .await?,
        ),
        "probe_node_exit" => {
            encode(commands::probe_node_exit(arg(&mut args, "name")?, arg(&mut args, "fresh")?, arg(&mut args, "host")?).await?)
        }
        "lan_address" => encode(commands::lan_address().await?),
        "ai_bridge_status" => encode(commands::ai_bridge_status().await?),
        "ai_bridge_grant" => encode(commands::ai_bridge_grant(arg(&mut args, "enabled")?).await?),
        "ai_bridge_undo" => encode(commands::ai_bridge_undo(app.clone(), arg(&mut args, "checkpoint")?).await?),
        "ai_bridge_set_enabled" => encode(commands::ai_bridge_set_enabled(arg(&mut args, "enabled")?).await?),
        "ai_bridge_install" => encode(commands::ai_bridge_install(arg(&mut args, "agent")?).await?),
        "ai_bridge_uninstall" => encode(commands::ai_bridge_uninstall(arg(&mut args, "agent")?).await?),
        "proxy_connections" => encode(commands::proxy_connections().await?),
        "proxy_close_connection" => encode(commands::proxy_close_connection(arg(&mut args, "id")?).await?),
        "proxy_close_connections" => encode(commands::proxy_close_connections(arg(&mut args, "targets")?).await?),
        "proxy_close_all_connections" => encode(commands::proxy_close_all_connections().await?),
        "proxy_kernel_logs" => encode(commands::proxy_kernel_logs(arg(&mut args, "after")?, arg(&mut args, "level")?).await?),
        "restart_app" => {
            commands::restart_app(app.clone());
            encode(())
        }
        _ => Err("未知命令".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn panel_cannot_change_ai_permissions_or_read_imports() {
        for name in [
            "pause_telemetry",
            "ai_bridge_grant",
            "ai_bridge_undo",
            "ai_bridge_set_enabled",
            "ai_bridge_install",
            "ai_bridge_uninstall",
            "take_deep_link_import",
            "webdav_save",
            "restart_app",
        ] {
            assert!(!panel_allowed(name, &Value::Null));
        }
        assert!(panel_allowed("proxy_select", &Value::Null));
        assert!(panel_allowed(
            "update_settings",
            &serde_json::json!({"patch":{"theme":"obsidian"}})
        ));
        assert!(!panel_allowed(
            "update_settings",
            &serde_json::json!({"patch":{"theme":"obsidian","globalShortcuts":true}})
        ));
        assert!(!panel_allowed("export_clash_config", &serde_json::json!({"main":true})));
    }
    #[test]
    fn panel_gets_only_link_availability() {
        let n = serde_json::from_value(serde_json::json!({
            "id":"sample","host":"example.invalid","subUrl":"private",
            "panelUrl":"private","panelUsername":"private","mihomoSubUrl":"private",
            "createdAt":"","sshKeyPath":"private"
        }))
        .unwrap();
        let out = panel_nodes(&[n]);
        assert_eq!(out[0]["hasSubscription"], true);
        assert_eq!(out[0]["panelConfigured"], true);
        assert!(!out[0].to_string().contains("private"));
    }
    #[test]
    fn proxy_and_panel_snapshots_filter_client_details() {
        let sample = serde_json::from_value(serde_json::json!({
            "nodeId":"demo", "timestamp":1, "healthScore":0, "healthStatus":"demo",
            "jitterMs":0.0, "packetLossPct":0.0, "history":[],
            "xui":crate::models::XuiStatus::default(),
            "localShield":crate::models::LocalShieldStatus::default(),
            "subscription":{"profileId":"test","profileName":"demo","nodeCount":2,"mihomoConnected":true,
              "selected":"auto","proxyFlag":"","delayMs":15},
            "clients":[{"email":"private","subUrl":"private","subId":"private",
              "enable":true,"upBytes":7,"downBytes":0,"totalBytes":0,"resetDay":1,"online":true}]
        })).unwrap();
        let proxy = super::super::ProxySnapshot::from(&sample);
        assert_eq!(serde_json::to_value(proxy).unwrap(), serde_json::json!({
            "nodeId":"demo", "timestamp":1, "localShield":sample.local_shield, "subscription":sample.subscription
        }));
        let panel = super::super::snapshot_json("popover", &sample).unwrap();
        assert!(!panel.contains("private"));
        assert!(super::super::snapshot_json("main", &sample).unwrap().contains("private"));
        assert_eq!(snapshot_reply(false, Some(sample)).unwrap().get(), panel);
    }
    #[test]
    fn argument_errors_do_not_leak_values() {
        let mut input = serde_json::json!({"id":"private"});
        assert!(arg::<u32>(&mut input, "id").unwrap_err().ends_with("错误 id"));
        assert_eq!(arg::<Option<String>>(&mut input, "missing").unwrap(), None);
    }
}
