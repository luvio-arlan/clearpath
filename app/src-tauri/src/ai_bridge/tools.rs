use crate::commands;
use crate::models::{CustomConfig, ImportSubscriptionRequest};
use crate::state::CockpitState;
use serde_json::{json, Map, Value};
use std::sync::Arc;
use crate::desktop::ServiceEmitter;
use tauri::{AppHandle, Manager};

pub struct ToolSpec {
    pub name: &'static str,
    pub description: &'static str,
    pub mutates: bool,
    schema: fn() -> Value,
}

impl ToolSpec {
    pub fn needs_grant(&self) -> bool {
        self.mutates || matches!(self.name, "run_vps_diagnostics" | "run_wifi_diag" | "run_leak_check" | "test_latency" | "trace_route" | "check_exit")
    }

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
    ToolSpec { name: "diagnose_network", description: "自动分析最近的内核、DNS、IPv6、Wi-Fi 和丢包证据。返回发现、缺失项、建议复查工具、写授权期限与上次 AI 配置撤销点。无主动探测。", mutates: false, schema: empty },
    ToolSpec { name: "rollback_config", description: "按 diagnose_network 的 checkpoint 撤销本次运行的最近一次 AI 自定义配置修改。其他编辑发生后拒绝覆盖。", mutates: true, schema: || obj(json!({"checkpoint":{"type":"string"}}), &["checkpoint"]) },
    ToolSpec { name: "get_status", description: "读取澄径代理现状：内核状态、出站模式（rule 规则/global 全局/direct 直连）、当前订阅、主策略组与正在使用的线路。调整任何设置前先调用。", mutates: false, schema: empty },
    ToolSpec { name: "set_proxy_enabled", description: "开启或关闭代理（TUN 接管全部流量）。首次开启可能弹出系统授权。可选 profileId 指定启用哪个订阅。", mutates: true, schema: || obj(json!({ "enabled": { "type": "boolean" }, "profileId": { "type": "string" } }), &["enabled"]) },
    ToolSpec { name: "set_mode", description: "切换出站模式：rule=规则分流（国内直连、海外与 AI 走代理，推荐），global=全部走代理，direct=全部直连。", mutates: true, schema: || obj(json!({ "mode": { "type": "string", "enum": ["rule", "global", "direct"] } }), &["mode"]) },
    ToolSpec { name: "list_proxies", description: "列出策略组与线路（含延迟 ms）。可选 group 只看某个策略组。", mutates: false, schema: || obj(json!({ "group": { "type": "string" } }), &[]) },
    ToolSpec { name: "select_proxy", description: "在策略组中切换线路，名称须与 list_proxies 返回完全一致。", mutates: true, schema: || obj(json!({ "group": { "type": "string" }, "name": { "type": "string" } }), &["group", "name"]) },
    ToolSpec { name: "test_latency", description: "对策略组内所有线路测速并返回结果；不传 group 时测主策略组。", mutates: false, schema: || obj(json!({ "group": { "type": "string" } }), &[]) },
    ToolSpec { name: "list_subscriptions", description: "列出已导入的订阅：ID、名称、线路数、流量与到期、更新时间。", mutates: false, schema: empty },
    ToolSpec { name: "import_subscription", description: "导入用户提供的订阅链接（Clash/Mihomo、Sing-box、V2Ray/Xray、Surge 格式）或原始配置文本。", mutates: true, schema: || obj(json!({ "url": { "type": "string" }, "rawContent": { "type": "string" }, "name": { "type": "string" } }), &[]) },
    ToolSpec { name: "update_subscription", description: "立即更新指定订阅；若正在使用会自动热重载内核。", mutates: true, schema: || obj(json!({ "id": { "type": "string" } }), &["id"]) },
    ToolSpec { name: "get_config", description: "读取脱敏内核偏好（CustomConfig）：端口、TUN、DNS、Fake-IP 白名单（fakeIpFilter）、IPv6、QUIC、嗅探、指纹、合并/托管模式、国内直连、直连白名单（bypass）、链式落地、自定义规则等，不返回附加 YAML 或备注。", mutates: false, schema: empty },
    ToolSpec { name: "update_config", description: "按字段修改内核偏好并热生效。patch 只需包含要改的 camelCase 字段（字段名同 get_config）。新增白名单优先用 add_fake_ip_filter / add_bypass 避免覆盖既有项。", mutates: true, schema: || obj(json!({ "patch": { "type": "object" } }), &["patch"]) },
    ToolSpec {
        name: "configure_anti_leak",
        description: "一键配置防泄露保护与网络调优并热生效：支持 dnsAntiLeak（内置加密 DNS + Fake-IP）、ipv6AntiLeak（禁用 IPv6 绕行）、blockQuic（拦截 UDP/443）、snifferEnable、tcpConcurrent、dnsEnhancedMode（fake-ip/redir-host）及 restoreSafeMode（一键恢复防泄露安心基线，保留规则与白名单）。",
        mutates: true,
        schema: || obj(json!({
            "dnsAntiLeak": { "type": "boolean", "description": "开启/关闭内置防泄露 DNS（开启时自动切到 fake-ip）" },
            "ipv6AntiLeak": { "type": "boolean", "description": "true=禁用 IPv6 防止绕行泄露，false=允许 IPv6" },
            "blockQuic": { "type": "boolean", "description": "拦截海外 UDP/443 QUIC 流量" },
            "snifferEnable": { "type": "boolean", "description": "开启/关闭域名嗅探" },
            "tcpConcurrent": { "type": "boolean", "description": "开启/关闭 TCP 并发建连" },
            "dnsEnhancedMode": { "type": "string", "enum": ["fake-ip", "redir-host"] },
            "restoreSafeMode": { "type": "boolean", "description": "一键恢复安心防泄露基线（保留用户规则、白名单、中转链与端口）" }
        }), &[]),
    },
    ToolSpec {
        name: "add_fake_ip_filter",
        description: "向 Fake-IP 白名单追加条目并热生效：域名/通配符（如 *.corp.com、+.internal.net、geosite:cn）写入 dns.fake-ip-filter（返回真实 IP 而不破坏原代理分流）；若传入公司 IP 或 CIDR 网段（如 10.20.0.0/16、172.16.8.10），自动追加到直连与 TUN 绕过白名单（route-exclude-address + IP-CIDR,DIRECT,no-resolve）。",
        mutates: true,
        schema: || obj(json!({
            "entries": { "type": "array", "items": { "type": "string" }, "description": "域名、通配符、geosite:* 或公司 IP/CIDR 列表" },
            "note": { "type": "string", "description": "可选备注，如「公司内网」" }
        }), &["entries"]),
    },
    ToolSpec {
        name: "remove_fake_ip_filter",
        description: "从 Fake-IP 白名单移除指定域名/通配符（若传入 IP/CIDR 则同步从直连白名单移除）并热生效。",
        mutates: true,
        schema: || obj(json!({ "entries": { "type": "array", "items": { "type": "string" } } }), &["entries"]),
    },
    ToolSpec {
        name: "add_bypass",
        description: "向直连与 TUN 绕过白名单安全追加公司内网域名、通配符、关键词或 IP/CIDR（自动生成 fake-ip-filter + nameserver-policy + route-exclude-address + DIRECT 规则），与现有条目合并去重，不覆盖已有数据。",
        mutates: true,
        schema: || obj(json!({
            "entries": { "type": "array", "items": { "type": "string" }, "description": "如 *.corp.local、oa.company.com、10.20.0.0/16、172.16.8.10" },
            "dns": { "type": "array", "items": { "type": "string" }, "description": "可选公司内网 DNS，如 [\"10.0.0.53\"]，留空使用本地系统 DNS" },
            "note": { "type": "string", "description": "可选备注" }
        }), &["entries"]),
    },
    ToolSpec {
        name: "remove_bypass",
        description: "从直连与 TUN 绕过白名单移除指定域名、通配符或 IP/CIDR 并热生效。",
        mutates: true,
        schema: || obj(json!({ "entries": { "type": "array", "items": { "type": "string" } } }), &["entries"]),
    },
    ToolSpec { name: "add_rules", description: "追加自定义分流规则（Clash 语法 TYPE,PAYLOAD,TARGET，如 DOMAIN-SUFFIX,openai.com,PROXY 或 GEOIP,JP,DIRECT,no-resolve）。自定义规则优先于订阅规则。TARGET 可用 DIRECT/REJECT 或 list_proxies 中的策略组名。", mutates: true, schema: || obj(json!({ "rules": { "type": "array", "items": { "type": "string" } } }), &["rules"]) },
    ToolSpec { name: "remove_rules", description: "删除自定义分流规则（按整行文本匹配，忽略大小写）。", mutates: true, schema: || obj(json!({ "rules": { "type": "array", "items": { "type": "string" } } }), &["rules"]) },
    ToolSpec { name: "list_rules", description: "查看内核当前生效的完整规则（按优先级）。可选 query 过滤、limit 限制条数（默认 200）。", mutates: false, schema: || obj(json!({ "query": { "type": "string" }, "limit": { "type": "integer" } }), &[]) },
    ToolSpec { name: "check_exit", description: "检测出口：当前出口 IP、地区、ASN、纯净度，ChatGPT/Claude/Gemini 是否可用及各自真实出口 IP，Google/GitHub/国内网站连通与 IPv6 泄露。", mutates: false, schema: || obj(json!({ "force": { "type": "boolean" } }), &[]) },
    ToolSpec { name: "run_leak_check", description: "执行综合防泄露体检：检测出口 IPv4、DNS 泄露（Fake-IP 拦截与递归解析器/EDNS 归属）、IPv6 泄露，并附带当前内核防泄露策略现状。", mutates: false, schema: empty },
    ToolSpec { name: "trace_route", description: "实测指定域名或 IP 在当前内核中的真实命中规则与出站链路（如直连/代理/拦截及策略组路径），排查访问异常与分流问题。", mutates: false, schema: || obj(json!({ "host": { "type": "string", "description": "域名或 IP，如 api.openai.com、oa.company.com" } }), &["host"]) },
    ToolSpec { name: "list_connections", description: "查看本机实时活动连接（按流量降序），支持按域名/进程/规则/出站名过滤。", mutates: false, schema: || obj(json!({ "query": { "type": "string" }, "limit": { "type": "integer" } }), &[]) },
    ToolSpec { name: "close_connections", description: "断开指定连接（传 id）或断开全部活动连接并刷新 DNS 缓存（传 all: true），改完规则或白名单后可立即让旧连接重连。", mutates: true, schema: || obj(json!({ "id": { "type": "string" }, "all": { "type": "boolean" } }), &[]) },
    ToolSpec { name: "get_kernel_logs", description: "获取已脱敏的 Mihomo 内核日志（默认 warning，可选 debug/info/warning/error），用于排查 DNS、TLS 或节点断流故障。", mutates: false, schema: || obj(json!({ "level": { "type": "string", "enum": ["debug", "info", "warning", "error"] }, "limit": { "type": "integer" } }), &[]) },
    ToolSpec { name: "run_wifi_diag", description: "运行本机 Wi-Fi 无线与网关链路诊断（频段、信道拥堵、RSSI/SNR、网关延迟抖动与根因归因）；includeSpeedTest=true 时追加 Bufferbloat 测速。", mutates: false, schema: || obj(json!({ "includeSpeedTest": { "type": "boolean" } }), &[]) },
    ToolSpec { name: "run_wifi_fix", description: "执行本机 Wi-Fi 安全调优（保证 TUN 不断流）：flush_dns_cache（刷新系统 DNS 缓存）、prioritize_wifi（提升 Wi-Fi 服务优先级）、reconnect_5ghz（重连 5GHz）、auto_tune_all（综合调优）。", mutates: true, schema: || obj(json!({ "action": { "type": "string", "enum": ["auto_tune_all", "prioritize_wifi", "reconnect_5ghz", "flush_dns_cache"] } }), &["action"]) },
    ToolSpec { name: "list_vps_nodes", description: "列出已纳管的 VPS 节点列表（脱敏，不含密钥与凭据）。", mutates: false, schema: empty },
    ToolSpec { name: "run_vps_diagnostics", description: "对指定或当前激活的 VPS 节点运行深度体检：audit=SSH 内核/BBR/防火墙审计，ip_care=IP 纯净度/DNSBL/Google 雷达/AI 风控体检，carriers=电信/联通/移动三网质量探针。", mutates: false, schema: || obj(json!({ "action": { "type": "string", "enum": ["audit", "ip_care", "carriers"] }, "nodeId": { "type": "string" } }), &["action"]) },
    ToolSpec { name: "preview_config", description: "校验最终配置并返回规则、线路与问题计数，不返回 YAML。", mutates: false, schema: || obj(json!({ "profileId": { "type": "string" } }), &[]) },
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

pub(super) async fn save_config(app: &AppHandle, cfg: CustomConfig, expected: CustomConfig) -> Result<CustomConfig, String> {
    let state = Arc::clone(app.state::<Arc<CockpitState>>().inner());
    tokio::spawn(crate::subscription::config_save::commit(app.clone(), state, expected, cfg, true))
        .await.map_err(|_| "配置保存任务异常".to_string())?
}

fn rule_key(r: &str) -> String {
    r.split(',').map(str::trim).collect::<Vec<_>>().join(",").to_ascii_uppercase()
}

pub async fn call(app: &AppHandle, name: &str, args: &Value) -> Result<Value, String> {
    let spec = find(name).ok_or_else(|| format!("未知工具：{name}"))?;
    if !args.is_object() { return Err("参数必须是对象".into()); }
    if spec.needs_grant() && (!super::server::is_enabled() || super::server::write_until().is_none()) {
        return Err("当前只读。请在澄径的 AI Agent 接入面板临时授权操作，再重试。".into());
    }
    let mut out = dispatch(app, name, args).await.map_err(|e| super::privacy::text(&e))?;
    super::privacy::clean(&mut out);
    if spec.mutates {
        let _ = app.broadcast("cockpit://ai-bridge-changed", name);
    }
    Ok(out)
}

async fn dispatch(app: &AppHandle, name: &str, args: &Value) -> Result<Value, String> {
    let state = || app.state::<Arc<CockpitState>>();
    match name {
        "diagnose_network" => Ok(super::diagnosis::diagnose(&state()).await),
        "rollback_config" => {
            crate::subscription::config_save::undo(app.clone(), Arc::clone(state().inner()), need_str(args,"checkpoint")?).await?;
            Ok(json!({"rolledBack":true}))
        }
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
                    .map(|p| json!({ "id": p.id, "name": p.name, "format": p.format, "nodeCount": p.node_count, "updatedAt": p.updated_at, "hasError": p.last_error.is_some(), "active": active.as_deref() == Some(p.id.as_str()) }))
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
            let expected = load_config().await?;
            let mut merged: Map<String, Value> = match to_value(&expected)? {
                Value::Object(m) => m,
                _ => return Err("配置格式异常".into()),
            };
            for (k, v) in patch {
                let encoded = v.to_string();
                if k == "extraYaml" || ["x.x.x", "已隐藏", "<ipv6>"].iter().any(|s| encoded.contains(s)) {
                    return Err("附加 YAML 或含脱敏占位符的字段请在本机编辑".into());
                }
                if !merged.contains_key(k) {
                    return Err(format!("未知字段 {k}，请先用 get_config 查看可用字段"));
                }
                merged.insert(k.clone(), v.clone());
            }
            let cfg: CustomConfig = serde_json::from_value(Value::Object(merged)).map_err(|e| format!("字段类型不正确：{e}"))?;
            to_value(save_config(app, cfg, expected).await?)
        }
        "add_rules" | "remove_rules" => {
            let rules: Vec<String> = args.get("rules").and_then(Value::as_array).ok_or("rules 必须是数组")?.iter().filter_map(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
            let expected = load_config().await?;
            let mut cfg = expected.clone();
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
            let saved = save_config(app, cfg, expected).await?;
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
            let errors = res.issues.iter().filter(|i| i.severity == "error").count();
            Ok(json!({ "proxyCount": res.proxy_count, "ruleCount": res.rule_count,
                "errorCount": errors, "issueCount": res.issues.len() }))
        }
        _ => super::expert_tools::dispatch(app, name, args).await,
    }
}
