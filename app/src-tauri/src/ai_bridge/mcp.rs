use super::server::{BridgeRequest, BridgeResponse, MAX_REQUEST_BYTES};
use super::tools::TOOLS;
use serde_json::{json, Value};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

const CURRENT: &str = "2026-07-28";
const PROTOCOLS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS: &str = "澄径 Clearpath 是本机网络专家与 Mihomo（Clash Meta）代理控制中枢。用自然语言帮用户完成全链路网络观测、防泄露与调优：\
默认只读，主动诊断与写入须用户在主窗口临时授权。先用 diagnose_network 分析证据，缺样时说明限制。回滚只支持最近一次 AI 自定义配置。1) 调整前先用 get_status / get_config 摸清现状；切线路前用 list_proxies / test_latency；\
2) 公司 IP/网段或内网域名加入 Fake-IP 白名单优先用 add_fake_ip_filter（域名写 fake-ip-filter、IP/CIDR 自动写 TUN 绕过）或 add_bypass（直连 + 可指定内网 DNS）；\
3) 检查或修复 DNS/IPv6 泄露用 run_leak_check 与 configure_anti_leak（支持一键 restoreSafeMode），改完可用 close_connections(all=true) 刷新旧连接；\
4) 排查访问异常/卡顿用 trace_route、list_connections、get_kernel_logs、check_exit、run_wifi_diag/run_wifi_fix 与 list_vps_nodes/run_vps_diagnostics。\
订阅链接、节点凭据与密钥属于用户隐私，绝不在回复中完整复述。";

fn tool_list() -> Value {
    Value::Array(
        TOOLS
            .iter()
            .map(|t| json!({
                "name": t.name, "description": t.description, "inputSchema": t.input_schema(),
                "outputSchema": output_schema(t.name),
                "annotations": { "readOnlyHint": !t.mutates, "destructiveHint": t.mutates,
                    "openWorldHint": t.needs_grant() },
                "_meta": {"app.clearpath/requiresGrant": t.needs_grant()}
            }))
            .collect(),
    )
}

fn fields(pairs: &[(&str, &str)]) -> Value {
    let mut schema = json!({"type":"object","properties":{}});
    for (key, kind) in pairs {
        schema["properties"][*key] = json!({"type":kind});
    }
    schema
}

fn output_schema(name: &str) -> Value {
    match name {
        "diagnose_network" => json!({"type":"object","required":["phase","evidence","findings","missingSamples"],
            "properties":{"phase":{"type":"string"},"evidence":{"type":"object"},"missingSamples":{"type":"boolean"},
             "findings":{"type":"array","items":{"type":"object","required":["code","advice","nextTool"]}}}}),
        "rollback_config" => json!({"type":"object","properties":{"rolledBack":{"type":"boolean"}},"required":["rolledBack"]}),
        "preview_config" => json!({"type":"object","required":["proxyCount","ruleCount","issueCount","errorCount"]}),
        "list_subscriptions" | "list_rules" | "list_vps_nodes" =>
            json!({"type":"object","properties":{"items":{"type":"array"}},"required":["items"]}),
        "get_status" => fields(&[("engine","object"),("proxy","object")]),
        "set_proxy_enabled" | "set_mode" => fields(&[("phase","string"),("mode","string")]),
        "list_proxies" | "select_proxy" | "test_latency" => fields(&[("connected","boolean"),("groups","array")]),
        "import_subscription" | "update_subscription" => fields(&[("id","string"),("nodeCount","integer")]),
        "update_config" | "get_config" => fields(&[("mode","string"),("mixedPort","integer"),("customRules","array")]),
        "add_rules" | "remove_rules" => fields(&[("customRules","array")]),
        "add_fake_ip_filter" | "remove_fake_ip_filter" | "add_bypass" | "remove_bypass" => fields(&[("bypassCount","integer")]),
        "configure_anti_leak" => fields(&[("antiLeak","object"),("changed","array")]),
        "check_exit" => fields(&[("checkedAtMs","integer"),("mode","string")]),
        "run_leak_check" => fields(&[("probe","object"),("config","object"),("runtime","object")]),
        "trace_route" => fields(&[("outcome","string"),("chains","array")]),
        "list_connections" => fields(&[("totalConnections","integer"),("connections","array")]),
        "close_connections" => fields(&[("closed","string"),("closedAll","boolean")]),
        "get_kernel_logs" => fields(&[("connected","boolean"),("entries","array")]),
        "run_wifi_diag" => fields(&[("checkedAt","string"),("radio","object")]),
        "run_wifi_fix" => fields(&[("ok","boolean"),("action","string")]),
        _ => json!({"type":"object","additionalProperties":true}),
    }
}

fn success(value: Value) -> Value {
    let result = match value {
        Value::Object(_) => value,
        Value::Array(_) => json!({"items":value}),
        _ => json!({"value":value}),
    };
    json!({"content":[{"type":"text","text":result.to_string()}], "structuredContent":result, "isError":false})
}

async fn forward(tool: &str, args: Value) -> Result<Value, String> {
    let file = tokio::task::spawn_blocking(crate::storage::ai_bridge::load_bridge_file)
        .await
        .map_err(|e| e.to_string())?;
    if file.port == 0 || file.token.is_empty() {
        return Err("未找到澄径：请先打开 Clearpath，并在「系统设置 → AI Agent 接入」中开启".into());
    }
    let mut stream = tokio::time::timeout(Duration::from_secs(3), TcpStream::connect(("127.0.0.1", file.port)))
        .await
        .map_err(|_| "连接澄径超时".to_string())?
        .map_err(|_| "澄径未运行：请先打开 Clearpath".to_string())?;
    let mut body = serde_json::to_vec(&BridgeRequest { token: file.token, tool: tool.into(), args }).map_err(|e| e.to_string())?;
    body.push(b'\n');
    if body.len() as u64 > MAX_REQUEST_BYTES { return Err("请求过大".into()); }
    tokio::time::timeout(Duration::from_secs(5), stream.write_all(&body))
        .await.map_err(|_| "写入请求超时")?.map_err(|e| e.to_string())?;
    let mut line = String::new();
    tokio::time::timeout(Duration::from_secs(120), BufReader::new(stream.take(MAX_REQUEST_BYTES * 8)).read_line(&mut line))
        .await
        .map_err(|_| "澄径响应超时".to_string())?
        .map_err(|e| e.to_string())?;
    let resp: BridgeResponse = serde_json::from_str(&line).map_err(|_| "澄径响应格式异常".to_string())?;
    if resp.ok {
        Ok(resp.result)
    } else {
        Err(resp.error.unwrap_or_else(|| "操作失败".into()))
    }
}

pub(crate) async fn respond(msg: &Value) -> Option<Value> {
    let id = msg.get("id").cloned()?;
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    let meta = params.get("_meta");
    let version = meta.and_then(|m| m.get("io.modelcontextprotocol/protocolVersion")).and_then(Value::as_str);
    let modern = version == Some(CURRENT);
    let supported: Vec<_> = std::iter::once(CURRENT).chain(PROTOCOLS).collect();
    if let Some(asked) = version.filter(|_| !modern) {
        return Some(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32022,
            "message":"Unsupported protocol version","data":{"requested":asked,"supported":supported}}}));
    }
    if (method == "server/discover" && !modern) || (modern &&
        !meta.and_then(|m|m.get("io.modelcontextprotocol/clientCapabilities")).is_some_and(Value::is_object)) {
        return Some(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32602,"message":"Missing version or client capabilities"}}));
    }
    let info = json!({"name":"clearpath","title":"澄径 Clearpath","version":env!("CARGO_PKG_VERSION")});
    let mut result = match method {
        "server/discover" => json!({"capabilities":{"tools":{}},"supportedVersions":supported,"instructions":INSTRUCTIONS}),
        "initialize" => {
            let asked = params.get("protocolVersion").and_then(Value::as_str).unwrap_or("");
            let version = PROTOCOLS.iter().find(|v| **v == asked).copied().unwrap_or(PROTOCOLS[0]);
            json!({
                "protocolVersion": version,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": info,
                "instructions": INSTRUCTIONS,
            })
        }
        "ping" => json!({}),
        "tools/list" => json!({ "tools": tool_list() }),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            if super::tools::find(name).is_none() {
                return Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32602, "message": format!("Unknown tool: {name}") } }));
            }
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            match forward(name, args).await {
                Ok(v) => success(v),
                Err(e) => json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
            }
        }
        _ => return Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("Method not found: {method}") } })),
    };
    if modern {
        result["resultType"] = "complete".into();
        result["_meta"] = json!({"io.modelcontextprotocol/serverInfo":info});
        if matches!(method,"server/discover" | "tools/list") {
            result["cacheScope"] = "private".into();
            result["ttlMs"] = 60_000.into();
        }
    }
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

async fn serve() {
    serve_stream(BufReader::new(tokio::io::stdin()), tokio::io::stdout()).await;
}

async fn serve_stream(mut input: impl tokio::io::AsyncBufRead + Unpin, mut out: impl tokio::io::AsyncWrite + Unpin) {
    loop {
        let mut line = Vec::new();
        match (&mut input).take(MAX_REQUEST_BYTES + 1).read_until(b'\n', &mut line).await {
            Err(_) | Ok(0) => break,
            Ok(n) if n as u64 > MAX_REQUEST_BYTES => {
                if !line.ends_with(b"\n") {
                    let mut chunk = Vec::new();
                    loop {
                        chunk.clear();
                        match (&mut input).take(8192).read_until(b'\n', &mut chunk).await {
                            Err(_) | Ok(0) => return,
                            Ok(_) if chunk.ends_with(b"\n") => break,
                            _ => {}
                        }
                    }
                }
                if out.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32600,\"message\":\"Request too large\"}}\n").await.is_err()
                    || out.flush().await.is_err() { break; }
                continue;
            }
            _ => {}
        }
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let reply = match serde_json::from_slice::<Value>(&line) {
            Ok(msg) => respond(&msg).await,
            Err(_) => Some(json!({ "jsonrpc": "2.0", "id": Value::Null, "error": { "code": -32700, "message": "Parse error" } })),
        };
        if let Some(reply) = reply {
            let mut text = reply.to_string();
            text.push('\n');
            if out.write_all(text.as_bytes()).await.is_err() || out.flush().await.is_err() {
                break;
            }
        }
    }
}

pub fn run_stdio() {
    match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(rt) => rt.block_on(serve()),
        Err(e) => eprintln!("clearpath mcp: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn modern_requests_are_stateless_and_legacy_handshake_still_works() {
        let mut msg = json!({"id":7, "method":"server/discover", "jsonrpc":"2.0", "params":{"_meta":{
            "io.modelcontextprotocol/protocolVersion":CURRENT, "io.modelcontextprotocol/clientCapabilities":{}
        }}});
        let r = respond(&msg).await.unwrap();
        assert_eq!(r["result"]["resultType"],"complete");
        assert_eq!(r["result"]["supportedVersions"][0],CURRENT);
        msg["method"]="tools/list".into();
        let r = respond(&msg).await.unwrap();
        assert_eq!(r["result"]["cacheScope"],"private");
        assert_eq!(r["result"]["_meta"]["io.modelcontextprotocol/serverInfo"]["name"],"clearpath");
        msg["params"]["_meta"]["io.modelcontextprotocol/protocolVersion"]="future".into();
        assert_eq!(respond(&msg).await.unwrap()["error"]["code"], -32022);
    }

    #[tokio::test]
    async fn oversized_or_non_utf8_lines_do_not_poison_the_next_request() {
        let mut data = vec![0xff; MAX_REQUEST_BYTES as usize + 16384];
        data.extend_from_slice(b"\n\xff\n{\"id\":1,\"method\":\"ping\",\"jsonrpc\":\"2.0\"}\n");
        let mut result = Vec::new();
        serve_stream(data.as_slice(), &mut result).await;
        let out: Vec<Value> = std::str::from_utf8(&result).unwrap().lines().map(|s| serde_json::from_str(s).unwrap()).collect();
        assert_eq!(out[0]["error"]["code"],-32600);
        assert_eq!(out[1]["error"]["code"],-32700);
        assert_eq!(out[2]["id"],1);
        assert_eq!(out[2]["result"], json!({}));
    }

    #[tokio::test]
    async fn handshake_and_tool_listing_follow_mcp_shape() {
        let init = respond(&json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-03-26" } })).await.unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(init["result"]["serverInfo"]["name"], "clearpath");
        assert!(respond(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).await.is_none());
        let list = respond(&json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" })).await.unwrap();
        let tools = list["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 32);
        assert!(tools.iter().all(|t| t["outputSchema"]["type"] == "object"));
        assert!(TOOLS.iter().all(|t| !t.mutates || t.needs_grant()));
        let msg = success(json!([1, 2]));
        assert_eq!(msg["structuredContent"], json!({"items":[1, 2]}));
        assert_eq!(serde_json::from_str::<Value>(msg["content"][0]["text"].as_str().unwrap()).unwrap(), msg["structuredContent"]);
        let names: std::collections::HashSet<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
        assert_eq!(names.len(), tools.len());
        for required in ["configure_anti_leak", "add_fake_ip_filter", "add_bypass", "run_leak_check", "trace_route", "run_wifi_diag"] {
            assert!(names.contains(required), "missing tool {required}");
        }
        assert!(tools.iter().all(|t| t["inputSchema"]["type"] == "object"));
        let unknown = respond(&json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "nope" } })).await.unwrap();
        assert_eq!(unknown["error"]["code"], -32602);
        let missing = respond(&json!({ "jsonrpc": "2.0", "id": 4, "method": "resources/list" })).await.unwrap();
        assert_eq!(missing["error"]["code"], -32601);
    }
}
