use crate::commands;
use crate::models::{CustomConfig, ImportSubscriptionRequest};
use crate::state::CockpitState;
use serde_json::{json, Map, Value};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};

pub struct ToolSpec {
    pub name: &'static str,
    pub description: &'static str,
    pub mutates: bool,
    schema: fn() -> Value,
}

impl ToolSpec {
    pub fn input_schema(&self) -> Value {
        (self.schema)()
    }
}

fn empty() -> Value {
    json!({ "type": "object", "properties": {} })
}

fn obj(props: Value, required: &[&str]) -> Value {
    json!({ "type": "object", "properties": props, "required": required })
}

pub const TOOLS: &[ToolSpec] = &[
    ToolSpec { name: "get_status", description: "读取澄径代理现状：内核状态、出站模式（rule 规则/global 全局/direct 直连）、当前订阅、主策略组与正在使用的线路。调整任何设置前先调用。", mutates: false, schema: empty },
    ToolSpec { name: "set_proxy_enabled", description: "开启或关闭代理（TUN 接管全部流量）。首次开启可能弹出系统授权。可选 profileId 指定启用哪个订阅。", mutates: true, schema: || obj(json!({ "enabled": { "type": "boolean" }, "profileId": { "type": "string" } }), &["enabled"]) },
    ToolSpec { name: "set_mode", description: "切换出站模式：rule=规则分流（国内直连、海外与 AI 走代理，推荐），global=全部走代理，direct=全部直连。", mutates: true, schema: || obj(json!({ "mode": { "type": "string", "enum": ["rule", "global", "direct"] } }), &["mode"]) },
    ToolSpec { name: "list_proxies", description: "列出策略组与线路（含延迟 ms）。可选 group 只看某个策略组。", mutates: false, schema: || obj(json!({ "group": { "type": "string" } }), &[]) },
    ToolSpec { name: "select_proxy", description: "在策略组中切换线路，名称须与 list_proxies 返回完全一致。", mutates: true, schema: || obj(json!({ "group": { "type": "string" }, "name": { "type": "string" } }), &["group", "name"]) },
    ToolSpec { name: "test_latency", description: "对策略组内所有线路测速并返回结果；不传 group 时测主策略组。", mutates: false, schema: || obj(json!({ "group": { "type": "string" } }), &[]) },
    ToolSpec { name: "list_subscriptions", description: "列出已导入的订阅：ID、名称、线路数、流量与到期、更新时间。", mutates: false, schema: empty },
    ToolSpec { name: "import_subscription", description: "导入用户提供的订阅链接（Clash/Mihomo、Sing-box、V2Ray/Xray、Surge 格式）或原始配置文本。", mutates: true, schema: || obj(json!({ "url": { "type": "string" }, "rawContent": { "type": "string" }, "name": { "type": "string" } }), &[]) },
    ToolSpec { name: "update_subscription", description: "立即更新指定订阅；若正在使用会自动热重载内核。", mutates: true, schema: || obj(json!({ "id": { "type": "string" } }), &["id"]) },
    ToolSpec { name: "get_config", description: "读取内核偏好（CustomConfig）：端口、TUN、DNS、IPv6、QUIC、嗅探、指纹、合并/托管模式、国内直连、直连白名单、链式落地、自定义规则等全部字段。", mutates: false, schema: empty },
    ToolSpec { name: "update_config", description: "按字段修改内核偏好并热生效。patch 只需包含要改的字段（字段名同 get_config，camelCase）。常用：composeMode(merge 保留订阅分组/managed 澄径精简)、cnDirect、blockQuic、ipv6、allowLan、mixedPort、dnsEnhancedMode(fake-ip/redir-host)、directDns/proxyDns、tunStack、clientFingerprint、chains([{relay,landing,enabled}])、bypass([{kind,value,dns,enabled,note}])。", mutates: true, schema: || obj(json!({ "patch": { "type": "object" } }), &["patch"]) },
    ToolSpec { name: "add_rules", description: "追加自定义分流规则（Clash 语法 TYPE,PAYLOAD,TARGET，如 DOMAIN-SUFFIX,openai.com,PROXY 或 GEOIP,JP,DIRECT,no-resolve）。自定义规则优先于订阅规则。TARGET 可用 DIRECT/REJECT 或 list_proxies 中的策略组名。", mutates: true, schema: || obj(json!({ "rules": { "type": "array", "items": { "type": "string" } } }), &["rules"]) },
    ToolSpec { name: "remove_rules", description: "删除自定义分流规则（按整行文本匹配，忽略大小写）。", mutates: true, schema: || obj(json!({ "rules": { "type": "array", "items": { "type": "string" } } }), &["rules"]) },
    ToolSpec { name: "list_rules", description: "查看内核当前生效的完整规则（按优先级）。可选 query 过滤、limit 限制条数（默认 200）。", mutates: false, schema: || obj(json!({ "query": { "type": "string" }, "limit": { "type": "integer" } }), &[]) },
    ToolSpec { name: "check_exit", description: "检测出口：当前出口 IP、地区、ASN、纯净度，ChatGPT/Claude/Gemini 是否可用及各自真实出口 IP，Google/GitHub/国内网站连通与 IPv6 泄露。", mutates: false, schema: || obj(json!({ "force": { "type": "boolean" } }), &[]) },
    ToolSpec { name: "preview_config", description: "生成最终 Mihomo YAML 与校验问题，用于确认修改效果。", mutates: false, schema: || obj(json!({ "profileId": { "type": "string" } }), &[]) },
];

pub fn find(name: &str) -> Option<&'static ToolSpec> {
    TOOLS.iter().find(|t| t.name == name)
}

fn arg_str(args: &Value, key: &str) -> Option<String> {
    args.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

fn need_str(args: &Value, key: &str) -> Result<String, String> {
    arg_str(args, key).ok_or_else(|| format!("缺少参数 {key}"))
}

fn to_value<T: serde::Serialize>(v: T) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|e| e.to_string())
}

fn trim_catalog(catalog: crate::mihomo::proxies::ProxyCatalog, only: Option<&str>) -> Value {
    let groups: Vec<Value> = catalog
        .groups
        .iter()
        .filter(|g| only.is_none_or(|n| g.name == n))
        .map(|g| {
            json!({
                "name": g.name, "type": g.kind, "now": g.now, "leaf": g.leaf, "selectable": g.selectable,
                "proxies": g.nodes.iter().take(300).map(|n| json!({ "name": n.name, "kind": n.kind, "delayMs": n.delay_ms })).collect::<Vec<_>>(),
            })
        })
        .collect();
    json!({ "connected": catalog.connected, "primaryGroup": catalog.group, "now": catalog.now, "leaf": catalog.leaf, "groups": groups })
}

async fn load_config() -> Result<CustomConfig, String> {
    commands::get_custom_config().await
}

async fn save_config(app: &AppHandle, cfg: CustomConfig) -> Result<CustomConfig, String> {
    commands::save_custom_config(cfg, app.clone(), app.state::<Arc<CockpitState>>()).await
}

fn rule_key(r: &str) -> String {
    r.split(',').map(str::trim).collect::<Vec<_>>().join(",").to_ascii_uppercase()
}

pub async fn call(app: &AppHandle, name: &str, args: &Value) -> Result<Value, String> {
    let spec = find(name).ok_or_else(|| format!("未知工具：{name}"))?;
    let out = dispatch(app, name, args).await?;
    if spec.mutates {
        let _ = app.emit("cockpit://ai-bridge-changed", name);
    }
    Ok(out)
}

async fn dispatch(app: &AppHandle, name: &str, args: &Value) -> Result<Value, String> {
    let state = || app.state::<Arc<CockpitState>>();
    match name {
        "get_status" => {
            let status = commands::engine_status(app.clone(), state()).await?;
            let catalog = crate::mihomo::proxies::catalog().await;
            Ok(json!({
                "engine": to_value(status)?,
                "proxy": { "connected": catalog.connected, "primaryGroup": catalog.group, "now": catalog.now, "leaf": catalog.leaf, "groupCount": catalog.groups.len() },
            }))
        }
        "set_proxy_enabled" => {
            let on = args.get("enabled").and_then(Value::as_bool).ok_or("缺少参数 enabled")?;
            let status = if on {
                commands::engine_start(arg_str(args, "profileId"), app.clone(), state()).await?
            } else {
                commands::engine_stop(app.clone(), state()).await?
            };
            to_value(status)
        }
        "set_mode" => to_value(commands::engine_set_mode(need_str(args, "mode")?, app.clone(), state()).await?),
        "list_proxies" => Ok(trim_catalog(crate::mihomo::proxies::catalog().await, arg_str(args, "group").as_deref())),
        "select_proxy" => {
            let group = need_str(args, "group")?;
            let catalog = commands::proxy_select(group.clone(), need_str(args, "name")?, app.clone(), state()).await?;
            Ok(trim_catalog(catalog, Some(&group)))
        }
        "test_latency" => {
            let group = match arg_str(args, "group") {
                Some(g) => g,
                None => crate::mihomo::proxies::catalog().await.group.ok_or("代理未开启，无法测速")?,
            };
            Ok(trim_catalog(commands::proxy_test(group.clone()).await?, Some(&group)))
        }
        "list_subscriptions" => {
            let subs = commands::list_subscriptions(state()).await?;
            let active = state().engine.snapshot().await.profile_id;
            Ok(Value::Array(
                subs.into_iter()
                    .map(|p| json!({ "id": p.id, "name": p.name, "format": p.format, "nodeCount": p.node_count, "userInfo": p.user_info, "updatedAt": p.updated_at, "lastError": p.last_error, "active": active.as_deref() == Some(p.id.as_str()) }))
                    .collect(),
            ))
        }
        "import_subscription" => {
            let req = ImportSubscriptionRequest { name: arg_str(args, "name"), url: arg_str(args, "url"), raw_content: arg_str(args, "rawContent"), profile_id: None };
            if req.url.is_none() && req.raw_content.is_none() {
                return Err("需要 url 或 rawContent".into());
            }
            let p = commands::import_subscription(req, state()).await?;
            Ok(json!({ "id": p.id, "name": p.name, "nodeCount": p.node_count, "format": p.format }))
        }
        "update_subscription" => {
            let p = commands::refresh_subscription(need_str(args, "id")?, app.clone(), state()).await?;
            Ok(json!({ "id": p.id, "name": p.name, "nodeCount": p.node_count, "updatedAt": p.updated_at }))
        }
        "get_config" => to_value(load_config().await?),
        "update_config" => {
            let patch = args.get("patch").and_then(Value::as_object).ok_or("patch 必须是对象")?;
            let mut merged: Map<String, Value> = match to_value(load_config().await?)? {
                Value::Object(m) => m,
                _ => return Err("配置格式异常".into()),
            };
            for (k, v) in patch {
                if !merged.contains_key(k) {
                    return Err(format!("未知字段 {k}，请先用 get_config 查看可用字段"));
                }
                merged.insert(k.clone(), v.clone());
            }
            let cfg: CustomConfig = serde_json::from_value(Value::Object(merged)).map_err(|e| format!("字段类型不正确：{e}"))?;
            to_value(save_config(app, cfg).await?)
        }
        "add_rules" | "remove_rules" => {
            let rules: Vec<String> = args.get("rules").and_then(Value::as_array).ok_or("rules 必须是数组")?.iter().filter_map(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
            let mut cfg = load_config().await?;
            if name == "add_rules" {
                let check = CustomConfig { custom_rules: rules.clone(), ..cfg.clone() };
                if let Some(bad) = crate::subscription::compose::validate_custom_config(&check, 1).into_iter().find(|i| i.severity == "error") {
                    return Err(bad.message);
                }
                let existing: Vec<String> = cfg.custom_rules.iter().map(|r| rule_key(r)).collect();
                cfg.custom_rules.extend(rules.into_iter().filter(|r| !existing.contains(&rule_key(r))));
            } else {
                let drop: Vec<String> = rules.iter().map(|r| rule_key(r)).collect();
                cfg.custom_rules.retain(|r| !drop.contains(&rule_key(r)));
            }
            let saved = save_config(app, cfg).await?;
            Ok(json!({ "customRules": saved.custom_rules }))
        }
        "list_rules" => {
            let query = arg_str(args, "query").map(|q| q.to_ascii_lowercase());
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(200).clamp(1, 2000) as usize;
            let rules = crate::mihomo::live_rules().await.ok_or("代理未开启，内核规则不可读；可用 preview_config 查看将生成的规则")?;
            let hits: Vec<_> = rules
                .into_iter()
                .enumerate()
                .filter(|(_, r)| query.as_ref().is_none_or(|q| format!("{},{},{}", r.rule_type, r.payload, r.proxy).to_ascii_lowercase().contains(q)))
                .take(limit)
                .map(|(i, r)| json!({ "index": i, "type": r.rule_type, "payload": r.payload, "target": r.proxy }))
                .collect();
            Ok(Value::Array(hits))
        }
        "check_exit" => {
            let force = args.get("force").and_then(Value::as_bool).unwrap_or(false);
            to_value(commands::probe_exit_profile_cmd(Some(force), app.clone(), state()).await?)
        }
        "preview_config" => {
            let profile = match arg_str(args, "profileId") {
                Some(id) => Some(id),
                None => state().engine.snapshot().await.profile_id,
            };
            let res = commands::compose_clash_config(profile, None).await?;
            let yaml: String = res.yaml.chars().take(60_000).collect();
            Ok(json!({ "yaml": yaml, "proxyCount": res.proxy_count, "ruleCount": res.rule_count, "issues": res.issues }))
        }
        _ => Err(format!("未知工具：{name}")),
    }
}
