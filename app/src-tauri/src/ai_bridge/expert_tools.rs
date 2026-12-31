use crate::commands;
use crate::models::{BypassEntry, CustomConfig};
use crate::state::CockpitState;
use crate::subscription::bypass::{canonical_cidr_or_ip, canonical_fake_ip_filter, parse_bypass_token};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Arc;
use tauri::{AppHandle, Manager};

fn str_list(args: &Value, key: &str) -> Result<Vec<String>, String> {
    let arr = args
        .get(key)
        .and_then(Value::as_array)
        .ok_or_else(|| format!("参数 {key} 必须是字符串数组"))?;
    Ok(arr
        .iter()
        .filter_map(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect())
}

fn opt_str_list(args: &Value, key: &str) -> Vec<String> {
    args.get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn arg_str(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn to_value<T: serde::Serialize>(v: T) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|e| e.to_string())
}

pub(crate) fn apply_anti_leak_patch(cfg: &mut CustomConfig, args: &Value) -> Result<Vec<String>, String> {
    let mut changed = Vec::new();
    if args.get("restoreSafeMode").and_then(Value::as_bool) == Some(true) {
        let base = CustomConfig::default();
        *cfg = CustomConfig {
            mode: cfg.mode.clone(),
            mixed_port: cfg.mixed_port,
            allow_lan: cfg.allow_lan,
            system_proxy: cfg.system_proxy,
            tun_enable: cfg.tun_enable,
            fake_ip_filter: cfg.fake_ip_filter.clone(),
            custom_rules: cfg.custom_rules.clone(),
            bypass: cfg.bypass.clone(),
            chains: cfg.chains.clone(),
            ..base
        };
        changed.push("restoreSafeMode".into());
    }
    if let Some(on) = args.get("dnsAntiLeak").and_then(Value::as_bool) {
        cfg.dns_enable = on;
        if on && cfg.dns_enhanced_mode != "fake-ip" {
            cfg.dns_enhanced_mode = "fake-ip".into();
        }
        changed.push(format!("dnsAntiLeak={on}"));
    }
    if let Some(mode) = arg_str(args, "dnsEnhancedMode") {
        if mode != "fake-ip" && mode != "redir-host" {
            return Err("dnsEnhancedMode 仅支持 fake-ip 或 redir-host".into());
        }
        cfg.dns_enhanced_mode = mode.clone();
        changed.push(format!("dnsEnhancedMode={mode}"));
    }
    if let Some(on) = args.get("ipv6AntiLeak").and_then(Value::as_bool) {
        cfg.ipv6 = !on;
        changed.push(format!("ipv6AntiLeak={on}"));
    }
    if let Some(on) = args.get("blockQuic").and_then(Value::as_bool) {
        cfg.block_quic = on;
        changed.push(format!("blockQuic={on}"));
    }
    if let Some(on) = args.get("snifferEnable").and_then(Value::as_bool) {
        cfg.sniffer_enable = on;
        changed.push(format!("snifferEnable={on}"));
    }
    if let Some(on) = args.get("tcpConcurrent").and_then(Value::as_bool) {
        cfg.tcp_concurrent = on;
        changed.push(format!("tcpConcurrent={on}"));
    }
    if changed.is_empty() {
        return Err("请至少提供一个防泄露参数（如 dnsAntiLeak、ipv6AntiLeak、blockQuic、restoreSafeMode）".into());
    }
    cfg.normalize_checked()?;
    Ok(changed)
}

pub(crate) fn apply_add_fake_ip_filter(
    cfg: &mut CustomConfig,
    entries: &[String],
    note: &str,
) -> Result<Value, String> {
    if entries.is_empty() {
        return Err("entries 不能为空".into());
    }
    let mut existing_filters: HashSet<String> = cfg.fake_ip_filter.iter().map(|s| s.to_ascii_lowercase()).collect();
    let mut existing_bypass: HashSet<String> = cfg.bypass.iter().map(|e| format!("{}:{}", e.kind, e.value)).collect();
    let mut added_filters = Vec::new();
    let mut added_cidrs = Vec::new();
    let mut skipped = Vec::new();

    for raw in entries {
        if let Some(cidr) = canonical_cidr_or_ip(raw) {
            let key = format!("cidr:{cidr}");
            if existing_bypass.insert(key) {
                cfg.bypass.push(BypassEntry {
                    kind: "cidr".into(),
                    value: cidr.clone(),
                    dns: Vec::new(),
                    enabled: true,
                    note: note.to_string(),
                });
                added_cidrs.push(cidr);
            }
            continue;
        }
        if let Some(filter) = canonical_fake_ip_filter(raw) {
            if existing_filters.insert(filter.to_ascii_lowercase()) {
                cfg.fake_ip_filter.push(filter.clone());
                added_filters.push(filter);
            }
            continue;
        }
        skipped.push(raw.clone());
    }

    cfg.normalize_checked()?;
    Ok(json!({
        "addedFakeIpFilters": added_filters,
        "addedCidrsToTunBypass": added_cidrs,
        "skipped": skipped,
        "fakeIpFilterCount": cfg.fake_ip_filter.len(),
        "bypassCount": cfg.bypass.len(),
        "note": "域名/通配符已写入 dns.fake-ip-filter；IP 与网段已自动写入直连白名单（tun.route-exclude-address + IP-CIDR,DIRECT,no-resolve），免经 Fake-IP 与 TUN。"
    }))
}

pub(crate) fn apply_remove_fake_ip_filter(cfg: &mut CustomConfig, entries: &[String]) -> Result<Value, String> {
    if entries.is_empty() {
        return Err("entries 不能为空".into());
    }
    let mut drop_filters = HashSet::new();
    let mut drop_cidrs = HashSet::new();
    for raw in entries {
        if let Some(cidr) = canonical_cidr_or_ip(raw) {
            drop_cidrs.insert(cidr);
        } else if let Some(filter) = canonical_fake_ip_filter(raw) {
            drop_filters.insert(filter.to_ascii_lowercase());
        } else {
            drop_filters.insert(raw.trim().to_ascii_lowercase());
        }
    }
    let before_f = cfg.fake_ip_filter.len();
    let before_b = cfg.bypass.len();
    cfg.fake_ip_filter.retain(|f| !drop_filters.contains(&f.to_ascii_lowercase()));
    cfg.bypass.retain(|b| !(b.kind == "cidr" && drop_cidrs.contains(&b.value)));
    cfg.normalize_checked()?;
    Ok(json!({
        "removedFakeIpFilters": before_f.saturating_sub(cfg.fake_ip_filter.len()),
        "removedCidrsFromBypass": before_b.saturating_sub(cfg.bypass.len()),
        "fakeIpFilter": cfg.fake_ip_filter,
        "bypassCount": cfg.bypass.len(),
    }))
}

pub(crate) fn apply_add_bypass(
    cfg: &mut CustomConfig,
    entries: &[String],
    dns: &[String],
    note: &str,
) -> Result<Value, String> {
    if entries.is_empty() {
        return Err("entries 不能为空".into());
    }
    let mut existing: HashSet<String> = cfg.bypass.iter().map(|e| format!("{}:{}", e.kind, e.value)).collect();
    let mut added = Vec::new();
    let mut skipped = Vec::new();
    for raw in entries {
        let Some(mut item) = parse_bypass_token(raw) else {
            skipped.push(raw.clone());
            continue;
        };
        if item.kind == "domain" || item.kind == "suffix" {
            item.dns = dns.to_vec();
        }
        item.note = note.to_string();
        let key = format!("{}:{}", item.kind, item.value);
        if existing.insert(key) {
            added.push(format!("{}:{}", item.kind, item.value));
            cfg.bypass.push(item);
        }
    }
    cfg.normalize_checked()?;
    Ok(json!({
        "added": added,
        "skipped": skipped,
        "bypassCount": cfg.bypass.len(),
        "bypass": cfg.bypass,
    }))
}

pub(crate) fn apply_remove_bypass(cfg: &mut CustomConfig, entries: &[String]) -> Result<Value, String> {
    if entries.is_empty() {
        return Err("entries 不能为空".into());
    }
    let mut drop_keys = HashSet::new();
    let mut drop_values = HashSet::new();
    for raw in entries {
        if let Some(parsed) = parse_bypass_token(raw) {
            drop_keys.insert(format!("{}:{}", parsed.kind, parsed.value));
            drop_values.insert(parsed.value);
        } else {
            let low = raw.trim().to_ascii_lowercase();
            drop_keys.insert(low.clone());
            drop_values.insert(low);
        }
    }
    let before = cfg.bypass.len();
    cfg.bypass.retain(|e| {
        !drop_keys.contains(&format!("{}:{}", e.kind, e.value)) && !drop_values.contains(&e.value)
    });
    cfg.normalize_checked()?;
    Ok(json!({
        "removed": before.saturating_sub(cfg.bypass.len()),
        "bypassCount": cfg.bypass.len(),
        "bypass": cfg.bypass,
    }))
}

pub(crate) async fn dispatch(app: &AppHandle, name: &str, args: &Value) -> Result<Value, String> {
    let state = || app.state::<Arc<CockpitState>>();
    match name {
        "configure_anti_leak" => {
            let expected = commands::get_custom_config().await?;
            let mut cfg = expected.clone();
            let changed = apply_anti_leak_patch(&mut cfg, args)?;
            let saved = commands::save_custom_config(cfg, expected, app.clone(), state()).await?;
            Ok(json!({
                "changed": changed,
                "antiLeak": {
                    "dnsEnable": saved.dns_enable,
                    "dnsEnhancedMode": saved.dns_enhanced_mode,
                    "ipv6Disabled": !saved.ipv6,
                    "blockQuic": saved.block_quic,
                    "snifferEnable": saved.sniffer_enable,
                    "tcpConcurrent": saved.tcp_concurrent,
                }
            }))
        }
        "add_fake_ip_filter" => {
            let entries = str_list(args, "entries")?;
            let note = arg_str(args, "note").unwrap_or_default();
            let expected = commands::get_custom_config().await?;
            let mut cfg = expected.clone();
            let summary = apply_add_fake_ip_filter(&mut cfg, &entries, &note)?;
            let _ = commands::save_custom_config(cfg, expected, app.clone(), state()).await?;
            Ok(summary)
        }
        "remove_fake_ip_filter" => {
            let entries = str_list(args, "entries")?;
            let expected = commands::get_custom_config().await?;
            let mut cfg = expected.clone();
            let summary = apply_remove_fake_ip_filter(&mut cfg, &entries)?;
            let _ = commands::save_custom_config(cfg, expected, app.clone(), state()).await?;
            Ok(summary)
        }
        "add_bypass" => {
            let entries = str_list(args, "entries")?;
            let dns = opt_str_list(args, "dns");
            let note = arg_str(args, "note").unwrap_or_default();
            let expected = commands::get_custom_config().await?;
            let mut cfg = expected.clone();
            let summary = apply_add_bypass(&mut cfg, &entries, &dns, &note)?;
            let _ = commands::save_custom_config(cfg, expected, app.clone(), state()).await?;
            Ok(summary)
        }
        "remove_bypass" => {
            let entries = str_list(args, "entries")?;
            let expected = commands::get_custom_config().await?;
            let mut cfg = expected.clone();
            let summary = apply_remove_bypass(&mut cfg, &entries)?;
            let _ = commands::save_custom_config(cfg, expected, app.clone(), state()).await?;
            Ok(summary)
        }
        "run_leak_check" => {
            let leak = commands::run_leak_check_cmd(app.clone(), state()).await?;
            let cfg = commands::get_custom_config().await?;
            let shield = crate::mihomo::probe_local_shield(false, false).await;
            Ok(json!({
                "probe": to_value(leak)?,
                "config": {
                    "dnsEnable": cfg.dns_enable,
                    "dnsEnhancedMode": cfg.dns_enhanced_mode,
                    "ipv6Disabled": !cfg.ipv6,
                    "blockQuic": cfg.block_quic,
                    "snifferEnable": cfg.sniffer_enable,
                    "fakeIpFilterCount": cfg.fake_ip_filter.len(),
                    "bypassCount": cfg.bypass.len(),
                },
                "runtime": {
                    "mihomoConnected": shield.mihomo_connected,
                    "mode": shield.mode,
                    "tunEnabled": shield.tun_enabled,
                    "fakeIpEnabled": shield.fake_ip_enabled,
                    "ipv6Disabled": shield.ipv6_disabled,
                    "quicBlocked": shield.quic_blocked,
                }
            }))
        }
        "trace_route" => {
            let host = arg_str(args, "host").ok_or("缺少参数 host")?;
            to_value(commands::trace_route(host).await?)
        }
        "list_connections" => {
            let query = arg_str(args, "query").map(|q| q.to_ascii_lowercase());
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(80).clamp(1, 500) as usize;
            let mut snap = commands::proxy_connections().await?;
            snap.connections.sort_by_key(|a| std::cmp::Reverse(a.download + a.upload));
            let total = snap.connections.len();
            let filtered: Vec<_> = snap
                .connections
                .into_iter()
                .filter(|c| {
                    query.as_ref().is_none_or(|q| {
                        c.host.to_ascii_lowercase().contains(q)
                            || c.process.to_ascii_lowercase().contains(q)
                            || c.rule.to_ascii_lowercase().contains(q)
                            || c.rule_payload.to_ascii_lowercase().contains(q)
                            || c.chains.iter().any(|ch| ch.to_ascii_lowercase().contains(q))
                    })
                })
                .take(limit)
                .collect();
            Ok(json!({
                "totalConnections": total,
                "returned": filtered.len(),
                "uploadTotal": snap.upload_total,
                "downloadTotal": snap.download_total,
                "connections": to_value(filtered)?,
            }))
        }
        "close_connections" => {
            if let Some(id) = arg_str(args, "id") {
                commands::proxy_close_connection(id.clone()).await?;
                Ok(json!({ "closed": id }))
            } else if args.get("all").and_then(Value::as_bool) == Some(true) {
                commands::proxy_close_all_connections().await?;
                Ok(json!({ "closedAll": true }))
            } else {
                Err("请传 id 关闭单条连接，或传 all: true 关闭全部连接并刷新 DNS 缓存".into())
            }
        }
        "get_kernel_logs" => {
            let level = arg_str(args, "level").unwrap_or_else(|| "warning".into());
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(80).clamp(1, 300) as usize;
            let batch = commands::proxy_kernel_logs(0, level).await?;
            let start = batch.entries.len().saturating_sub(limit);
            Ok(json!({
                "connected": batch.connected,
                "entries": to_value(&batch.entries[start..])?,
            }))
        }
        "run_wifi_diag" => {
            let include_speed = args.get("includeSpeedTest").and_then(Value::as_bool).unwrap_or(false);
            to_value(commands::run_local_wifi_diag_cmd(include_speed, app.clone(), state()).await?)
        }
        "run_wifi_fix" => {
            let action = arg_str(args, "action").ok_or("缺少参数 action")?;
            if !matches!(action.as_str(), "auto_tune_all" | "prioritize_wifi" | "reconnect_5ghz" | "flush_dns_cache") {
                return Err("action 仅支持 auto_tune_all、prioritize_wifi、reconnect_5ghz、flush_dns_cache".into());
            }
            to_value(commands::run_wifi_safe_fix_cmd(action, app.clone(), state()).await?)
        }
        "list_vps_nodes" => {
            let nodes = commands::list_nodes(state()).await?;
            let active = state().active_node_id.read().await.clone();
            Ok(Value::Array(
                nodes
                    .into_iter()
                    .map(|n| {
                        json!({
                            "id": n.id,
                            "name": n.name,
                            "city": n.city,
                            "ispTag": n.isp_tag,
                            "monthlyTotalGb": n.monthly_total_gb,
                            "resetDay": n.reset_day,
                            "active": active.as_deref() == Some(n.id.as_str()),
                        })
                    })
                    .collect(),
            ))
        }
        "run_vps_diagnostics" => {
            let action = arg_str(args, "action").ok_or("缺少参数 action（audit / ip_care / carriers）")?;
            let node_id = arg_str(args, "nodeId");
            match action.as_str() {
                "audit" => to_value(commands::run_ssh_audit_cmd(node_id, app.clone(), state()).await?),
                "ip_care" => to_value(commands::run_ip_care_cmd(node_id, app.clone(), state()).await?),
                "carriers" => to_value(
                    crate::jobs::poll_carriers_for_node(app, &state(), node_id.as_deref(), false).await?,
                ),
                _ => Err("action 仅支持 audit、ip_care、carriers".into()),
            }
        }
        _ => Err(format!("未知工具：{name}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fake_ip_filter_splits_company_domains_and_cidrs_and_removes_cleanly() {
        let mut cfg = CustomConfig::default();
        let res = apply_add_fake_ip_filter(
            &mut cfg,
            &[
                "*.corp.internal".into(),
                "10.20.0.0/16".into(),
                "172.16.8.10".into(),
                "oa.company.com".into(),
                "bad space".into(),
            ],
            "公司内网",
        )
        .unwrap();
        assert_eq!(res["addedFakeIpFilters"], json!(["*.corp.internal", "oa.company.com"]));
        assert_eq!(res["addedCidrsToTunBypass"], json!(["10.20.0.0/16", "172.16.8.10/32"]));
        assert_eq!(res["skipped"], json!(["bad space"]));
        assert_eq!(cfg.fake_ip_filter, vec!["*.corp.internal", "oa.company.com"]);
        assert_eq!(cfg.bypass.len(), 2);
        assert_eq!(cfg.bypass[0].note, "公司内网");

        let rm = apply_remove_fake_ip_filter(&mut cfg, &["*.corp.internal".into(), "172.16.8.10".into()]).unwrap();
        assert_eq!(rm["removedFakeIpFilters"], 1);
        assert_eq!(rm["removedCidrsFromBypass"], 1);
        assert_eq!(cfg.fake_ip_filter, vec!["oa.company.com"]);
        assert_eq!(cfg.bypass.len(), 1);
    }

    #[test]
    fn bypass_and_anti_leak_helpers_merge_and_preserve_user_entries() {
        let mut cfg = CustomConfig {
            ipv6: true,
            dns_enable: false,
            block_quic: false,
            mixed_port: 7899,
            fake_ip_filter: vec!["*.corp.local".into()],
            ..CustomConfig::default()
        };
        let add = apply_add_bypass(
            &mut cfg,
            &["*.corp.com".into(), "10.8.0.0/16".into()],
            &["10.0.0.53".into()],
            "公司",
        )
        .unwrap();
        assert_eq!(add["bypassCount"], 2);
        assert_eq!(cfg.bypass[0].dns, vec!["10.0.0.53"]);
        assert!(cfg.bypass[1].dns.is_empty());

        let changed = apply_anti_leak_patch(&mut cfg, &json!({ "restoreSafeMode": true })).unwrap();
        assert_eq!(changed, vec!["restoreSafeMode"]);
        assert!(!cfg.ipv6 && cfg.dns_enable && cfg.dns_enhanced_mode == "fake-ip" && cfg.block_quic);
        assert_eq!(cfg.mixed_port, 7899);
        assert_eq!(cfg.fake_ip_filter, vec!["*.corp.local"]);
        assert_eq!(cfg.bypass.len(), 2);

        let rm = apply_remove_bypass(&mut cfg, &["10.8.0.0/16".into()]).unwrap();
        assert_eq!(rm["removed"], 1);
        assert_eq!(cfg.bypass.len(), 1);
    }
}
