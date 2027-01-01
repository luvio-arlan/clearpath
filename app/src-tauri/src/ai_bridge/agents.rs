use serde::Serialize;
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

pub const SERVER_NAME: &str = "clearpath";
pub const MCP_ARG: &str = "--mcp";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Format {
    McpServers { typed: bool },
    VsCodeServers,
    OpenCodeMcp,
    ZedContextServers,
    CodexToml,
}

struct Target {
    id: &'static str,
    name: &'static str,
    format: Format,
    path: PathBuf,
    probe: PathBuf,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    pub id: String,
    pub name: String,
    pub detected: bool,
    pub installed: bool,
    pub config_path: String,
}

fn targets() -> Vec<Target> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let cfg = dirs::config_dir().unwrap_or_else(|| home.join(".config"));
    let dot_config = home.join(".config");
    vec![
        Target { id: "antigravity", name: "Antigravity", format: Format::McpServers { typed: false }, path: home.join(".gemini").join("config").join("mcp_config.json"), probe: home.join(".gemini").join("antigravity") },
        Target { id: "opencode", name: "OpenCode", format: Format::OpenCodeMcp, path: dot_config.join("opencode").join("opencode.json"), probe: dot_config.join("opencode") },
        Target { id: "claude-code", name: "Claude Code", format: Format::McpServers { typed: true }, path: home.join(".claude.json"), probe: home.join(".claude") },
        Target { id: "claude-desktop", name: "Claude Desktop", format: Format::McpServers { typed: false }, path: cfg.join("Claude").join("claude_desktop_config.json"), probe: cfg.join("Claude") },
        Target { id: "codex", name: "Codex CLI", format: Format::CodexToml, path: home.join(".codex").join("config.toml"), probe: home.join(".codex") },
        Target { id: "cursor", name: "Cursor", format: Format::McpServers { typed: false }, path: home.join(".cursor").join("mcp.json"), probe: home.join(".cursor") },
        Target { id: "vscode", name: "VS Code Copilot", format: Format::VsCodeServers, path: cfg.join("Code").join("User").join("mcp.json"), probe: cfg.join("Code").join("User") },
        Target { id: "windsurf", name: "Windsurf", format: Format::McpServers { typed: false }, path: home.join(".codeium").join("windsurf").join("mcp_config.json"), probe: home.join(".codeium").join("windsurf") },
        Target { id: "gemini-cli", name: "Gemini CLI", format: Format::McpServers { typed: false }, path: home.join(".gemini").join("settings.json"), probe: home.join(".gemini") },
        Target { id: "zed", name: "Zed", format: Format::ZedContextServers, path: dot_config.join("zed").join("settings.json"), probe: dot_config.join("zed") },
    ]
}

fn find(id: &str) -> Result<Target, String> {
    targets().into_iter().find(|t| t.id == id).ok_or_else(|| format!("未知的 Agent：{id}"))
}

fn entry(format: Format, exe: &str) -> Value {
    match format {
        Format::McpServers { typed: true } | Format::VsCodeServers => json!({ "type": "stdio", "command": exe, "args": [MCP_ARG] }),
        Format::OpenCodeMcp => json!({ "type": "local", "command": [exe, MCP_ARG], "enabled": true }),
        Format::ZedContextServers => json!({ "command": { "path": exe, "args": [MCP_ARG] } }),
        _ => json!({ "command": exe, "args": [MCP_ARG] }),
    }
}

fn container_key(format: Format) -> &'static str {
    match format {
        Format::VsCodeServers => "servers",
        Format::OpenCodeMcp => "mcp",
        Format::ZedContextServers => "context_servers",
        _ => "mcpServers",
    }
}

fn parse_object(existing: Option<&str>) -> Result<Map<String, Value>, String> {
    match existing.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(Map::new()),
        Some(text) => match serde_json::from_str::<Value>(text) {
            Ok(Value::Object(map)) => Ok(map),
            Ok(_) => Err("配置文件顶层不是 JSON 对象".into()),
            Err(_) => Err("配置文件含注释或格式非标准 JSON，请复制下方通用 MCP 配置手动添加".into()),
        },
    }
}

pub(crate) fn upsert_json(existing: Option<&str>, key: &str, value: Value) -> Result<String, String> {
    let mut root = parse_object(existing)?;
    let servers = root.entry(key.to_string()).or_insert_with(|| Value::Object(Map::new()));
    let Some(map) = servers.as_object_mut() else {
        return Err(format!("配置中的 {key} 不是对象"));
    };
    map.insert(SERVER_NAME.into(), value);
    serde_json::to_string_pretty(&Value::Object(root)).map(|s| s + "\n").map_err(|e| e.to_string())
}

pub(crate) fn remove_json(existing: Option<&str>, key: &str) -> Result<Option<String>, String> {
    let mut root = parse_object(existing)?;
    let removed = root.get_mut(key).and_then(Value::as_object_mut).and_then(|m| m.remove(SERVER_NAME)).is_some();
    if !removed {
        return Ok(None);
    }
    serde_json::to_string_pretty(&Value::Object(root)).map(|s| Some(s + "\n")).map_err(|e| e.to_string())
}

fn has_json(existing: Option<&str>, key: &str) -> bool {
    parse_object(existing).ok().and_then(|r| r.get(key).and_then(Value::as_object).map(|m| m.contains_key(SERVER_NAME))).unwrap_or(false)
}

fn parse_toml(text: &str) -> Result<toml_edit::DocumentMut, String> {
    text.parse().map_err(|_| "配置不是有效 TOML，请检查格式或使用通用配置".into())
}

fn remove_toml(existing: &str) -> Result<String, String> {
    let mut doc = parse_toml(existing)?;
    let Some(servers) = doc.get_mut("mcp_servers").and_then(toml_edit::Item::as_table_like_mut) else {
        return Ok(existing.into());
    };
    if servers.remove(SERVER_NAME).is_none() { return Ok(existing.into()); }
    Ok(doc.to_string())
}

fn upsert_toml(existing: &str, exe: &str) -> Result<String, String> {
    let mut doc = parse_toml(existing)?;
    if !doc.contains_key("mcp_servers") {
        let mut servers = toml_edit::Table::new();
        servers.set_implicit(true);
        doc["mcp_servers"] = toml_edit::Item::Table(servers);
    }
    let servers = doc["mcp_servers"].as_table_mut().ok_or("请在通用配置中手动合并内联 mcp_servers")?;
    let mut agent = toml_edit::Table::new();
    agent["command"] = toml_edit::value(exe);
    let mut args = toml_edit::Array::new();
    args.push(MCP_ARG);
    agent["args"] = toml_edit::value(args);
    servers.insert(SERVER_NAME, toml_edit::Item::Table(agent));
    Ok(doc.to_string())
}

fn installed(t: &Target, text: Option<&str>) -> bool {
    match t.format {
        Format::CodexToml => text.and_then(|s| parse_toml(s).ok()).is_some_and(|doc|
            doc.get("mcp_servers").and_then(toml_edit::Item::as_table_like).is_some_and(|t| t.contains_key(SERVER_NAME))),
        f => has_json(text, container_key(f)),
    }
}

pub fn list() -> Vec<AgentInfo> {
    targets()
        .into_iter()
        .map(|t| {
            let text = crate::storage::ai_bridge::read_agent_config(&t.path).ok().flatten();
            AgentInfo {
                id: t.id.into(),
                name: t.name.into(),
                detected: t.probe.exists() || text.is_some(),
                installed: installed(&t, text.as_deref()),
                config_path: t.path.to_string_lossy().to_string(),
            }
        })
        .collect()
}

pub fn install(id: &str, exe: &Path) -> Result<String, String> {
    let t = find(id)?;
    let exe = exe.to_string_lossy().to_string();
    let text = crate::storage::ai_bridge::read_agent_config(&t.path)?;
    let next = match t.format {
        Format::CodexToml => upsert_toml(text.as_deref().unwrap_or(""), &exe)?,
        f => upsert_json(text.as_deref(), container_key(f), entry(f, &exe))?,
    };
    crate::storage::ai_bridge::write_agent_config(&t.path, &next, text.as_deref())?;
    Ok(format!("已接入 {}，重启或重载 MCP 后即可调用澄径工具", t.name))
}

pub fn uninstall(id: &str) -> Result<String, String> {
    let t = find(id)?;
    let Some(text) = crate::storage::ai_bridge::read_agent_config(&t.path)? else {
        return Ok(format!("{} 未接入", t.name));
    };
    let next = match t.format {
        Format::CodexToml => Some(remove_toml(&text)?).filter(|n| *n != text),
        f => remove_json(Some(&text), container_key(f))?,
    };
    if let Some(next) = next {
        crate::storage::ai_bridge::write_agent_config(&t.path, &next, Some(&text))?;
    }
    Ok(format!("已从 {} 移除澄径", t.name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_upsert_preserves_foreign_keys_and_supports_opencode_and_zed() {
        let existing = r#"{"theme":"dark","mcpServers":{"other":{"command":"x"}}}"#;
        let next = upsert_json(Some(existing), "mcpServers", entry(Format::McpServers { typed: true }, "/A pp/clearpath")).unwrap();
        let v: Value = serde_json::from_str(&next).unwrap();
        assert_eq!(v["theme"], "dark");
        assert_eq!(v["mcpServers"]["other"]["command"], "x");
        assert_eq!(v["mcpServers"]["clearpath"]["args"][0], "--mcp");
        assert_eq!(v["mcpServers"]["clearpath"]["type"], "stdio");
        assert!(has_json(Some(&next), "mcpServers"));
        let removed = remove_json(Some(&next), "mcpServers").unwrap().unwrap();
        assert!(!has_json(Some(&removed), "mcpServers"));
        assert!(serde_json::from_str::<Value>(&removed).unwrap()["mcpServers"]["other"].is_object());
        assert_eq!(remove_json(Some(&removed), "mcpServers").unwrap(), None);

        let oc = upsert_json(Some(r#"{"model":"x"}"#), container_key(Format::OpenCodeMcp), entry(Format::OpenCodeMcp, "/bin/cp")).unwrap();
        let ocv: Value = serde_json::from_str(&oc).unwrap();
        assert_eq!(ocv["mcp"]["clearpath"]["type"], "local");
        assert_eq!(ocv["mcp"]["clearpath"]["command"], json!(["/bin/cp", "--mcp"]));
        assert_eq!(ocv["mcp"]["clearpath"]["enabled"], true);
        assert!(has_json(Some(&oc), "mcp"));

        let zed = upsert_json(None, container_key(Format::ZedContextServers), entry(Format::ZedContextServers, "/bin/cp")).unwrap();
        let zv: Value = serde_json::from_str(&zed).unwrap();
        assert_eq!(zv["context_servers"]["clearpath"]["command"]["path"], "/bin/cp");

        assert!(upsert_json(Some("// comment\n{}"), "mcpServers", json!({})).is_err());
        assert!(upsert_json(Some("[]"), "mcpServers", json!({})).is_err());
        assert!(upsert_json(None, "servers", json!({})).unwrap().contains("\"clearpath\""));
    }

    #[test]
    fn toml_multiline_strings_and_invalid_files_are_never_silently_damaged() {
        let existing = "instructions = \"\"\"\n[mcp_servers.clearpath]\nkeep\n\"\"\"\n";
        let next = upsert_toml(existing, "/bin/test").unwrap();
        assert_eq!(parse_toml(&next).unwrap()["instructions"].as_str(), Some("[mcp_servers.clearpath]\nkeep\n"));
        assert_eq!(remove_toml(existing).unwrap(), existing);
        assert!(upsert_toml("[bad", "/x").is_err());
        assert!(upsert_toml("mcp_servers = false", "/x").is_err());
    }

    #[test]
    fn toml_upsert_replaces_own_block_only() {
        let existing = "model = \"o3\"\n\n[mcp_servers.clearpath]\ncommand = \"old\"\nargs = []\n\n[mcp_servers.other]\ncommand = \"y\"\n";
        let next = upsert_toml(existing, r"C:\Program Files\Clearpath\clearpath.exe").unwrap();
        assert_eq!(next.matches("[mcp_servers.clearpath]").count(), 1);
        assert!(next.contains("[mcp_servers.other]\ncommand = \"y\""));
        assert_eq!(parse_toml(&next).unwrap()["mcp_servers"]["clearpath"]["command"].as_str(),
            Some(r"C:\Program Files\Clearpath\clearpath.exe"));
        assert!(!next.contains("\"old\""));
        let removed = remove_toml(&next).unwrap();
        assert!(!removed.contains("[mcp_servers.clearpath]"));
        assert!(removed.starts_with("model = \"o3\""));
        assert_eq!(upsert_toml("", "/x").unwrap(), "[mcp_servers.clearpath]\ncommand = \"/x\"\nargs = [\"--mcp\"]\n");
    }
}
