use super::server::{BridgeRequest, BridgeResponse, MAX_REQUEST_BYTES};
use super::tools::TOOLS;
use serde_json::{json, Value};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

const PROTOCOLS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS: &str = "澄径 Clearpath 是本机的 Mihomo（Clash Meta）代理客户端。用这些工具帮用户查看与调整代理：\
先 get_status 了解现状；切线路前 list_proxies；改设置用 update_config（只传要改的字段）；分流用 add_rules/remove_rules；\
改完用 check_exit 验证出口 IP 与 ChatGPT/Claude/Gemini 可用性。订阅链接与节点凭据属于用户隐私，不要在回复中完整复述。";

fn tool_list() -> Value {
    Value::Array(
        TOOLS
            .iter()
            .map(|t| json!({ "name": t.name, "description": t.description, "inputSchema": t.input_schema() }))
            .collect(),
    )
}

async fn forward(tool: &str, args: Value) -> Result<Value, String> {
    let file = tokio::task::spawn_blocking(crate::storage::ai_bridge::load_bridge_file)
        .await
        .map_err(|e| e.to_string())?;
    if file.port == 0 || file.token.is_empty() {
        return Err("未找到澄径：请先打开 Clearpath，并在「系统设置 → AI 接管」中开启".into());
    }
    let mut stream = tokio::time::timeout(Duration::from_secs(3), TcpStream::connect(("127.0.0.1", file.port)))
        .await
        .map_err(|_| "连接澄径超时".to_string())?
        .map_err(|_| "澄径未运行：请先打开 Clearpath".to_string())?;
    let mut body = serde_json::to_vec(&BridgeRequest { token: file.token, tool: tool.into(), args }).map_err(|e| e.to_string())?;
    body.push(b'\n');
    stream.write_all(&body).await.map_err(|e| e.to_string())?;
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
    let result = match method {
        "initialize" => {
            let asked = params.get("protocolVersion").and_then(Value::as_str).unwrap_or("");
            let version = PROTOCOLS.iter().find(|v| **v == asked).copied().unwrap_or(PROTOCOLS[0]);
            json!({
                "protocolVersion": version,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": "clearpath", "title": "澄径 Clearpath", "version": env!("CARGO_PKG_VERSION") },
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
                Ok(v) => json!({ "content": [{ "type": "text", "text": serde_json::to_string_pretty(&v).unwrap_or_default() }], "isError": false }),
                Err(e) => json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
            }
        }
        _ => return Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("Method not found: {method}") } })),
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

async fn serve() {
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut out = tokio::io::stdout();
    while let Ok(Some(line)) = lines.next_line().await {
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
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
    async fn handshake_and_tool_listing_follow_mcp_shape() {
        let init = respond(&json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-03-26" } })).await.unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(init["result"]["serverInfo"]["name"], "clearpath");
        assert!(respond(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).await.is_none());
        let list = respond(&json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" })).await.unwrap();
        let tools = list["result"]["tools"].as_array().unwrap();
        assert!(tools.len() >= 10);
        assert!(tools.iter().all(|t| t["inputSchema"]["type"] == "object"));
        let unknown = respond(&json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "nope" } })).await.unwrap();
        assert_eq!(unknown["error"]["code"], -32602);
        let missing = respond(&json!({ "jsonrpc": "2.0", "id": 4, "method": "resources/list" })).await.unwrap();
        assert_eq!(missing["error"]["code"], -32601);
    }
}
