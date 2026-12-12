mod agents;
mod expert_tools;
pub mod mcp;
mod server;
mod tools;

use serde::Serialize;

pub use server::spawn;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiBridgeStatus {
    pub enabled: bool,
    pub listening: bool,
    pub command: String,
    pub args: Vec<String>,
    pub tools: Vec<String>,
    pub agents: Vec<agents::AgentInfo>,
}

pub(crate) fn exe_path() -> Result<std::path::PathBuf, String> {
    std::env::current_exe().map_err(|e| format!("无法定位澄径程序路径：{e}"))
}

pub(crate) async fn status() -> Result<AiBridgeStatus, String> {
    let list = tokio::task::spawn_blocking(agents::list).await.map_err(|e| e.to_string())?;
    Ok(AiBridgeStatus {
        enabled: server::is_enabled(),
        listening: server::port() > 0,
        command: exe_path()?.to_string_lossy().to_string(),
        args: vec![agents::MCP_ARG.into()],
        tools: tools::TOOLS.iter().map(|t| t.name.to_string()).collect(),
        agents: list,
    })
}

pub mod commands {
    use super::{agents, server, status, AiBridgeStatus};

    #[tauri::command]
    pub async fn ai_bridge_status() -> Result<AiBridgeStatus, String> {
        status().await
    }

    #[tauri::command]
    pub async fn ai_bridge_set_enabled(enabled: bool) -> Result<AiBridgeStatus, String> {
        server::set_enabled(enabled).await?;
        status().await
    }

    #[tauri::command]
    pub async fn ai_bridge_install(agent: String) -> Result<String, String> {
        let exe = super::exe_path()?;
        let msg = tokio::task::spawn_blocking(move || agents::install(&agent, &exe)).await.map_err(|e| e.to_string())??;
        if !server::is_enabled() {
            server::set_enabled(true).await?;
        }
        Ok(msg)
    }

    #[tauri::command]
    pub async fn ai_bridge_uninstall(agent: String) -> Result<String, String> {
        tokio::task::spawn_blocking(move || agents::uninstall(&agent)).await.map_err(|e| e.to_string())?
    }
}
