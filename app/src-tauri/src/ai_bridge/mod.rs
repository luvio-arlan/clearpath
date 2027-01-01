mod agents;
mod diagnosis;
mod privacy;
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
    pub write_until_ms: Option<i64>,
    pub checkpoint: Option<String>,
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
        write_until_ms: server::write_until(),
        checkpoint: crate::subscription::config_save::checkpoint_id(),
        listening: server::port() > 0,
        command: exe_path()?.to_string_lossy().to_string(),
        args: vec![agents::MCP_ARG.into()],
        tools: tools::TOOLS.iter().map(|t| t.name.to_string()).collect(),
        agents: list,
    })
}

pub mod commands {
    use super::{agents, server, status, AiBridgeStatus};
    use tauri::{Emitter, Manager, WebviewWindow};

    pub(crate) fn require_main(window: &WebviewWindow) -> Result<(), String> {
        if window.label() != "main" { return Err("仅可在主窗口操作".into()); }
        Ok(())
    }

    #[tauri::command]
    pub async fn ai_bridge_grant(window: WebviewWindow, enabled: bool) -> Result<AiBridgeStatus, String> {
        require_main(&window)?;
        server::grant_write(enabled)?;
        status().await
    }

    #[tauri::command]
    pub async fn ai_bridge_undo(window: WebviewWindow, checkpoint: String) -> Result<AiBridgeStatus, String> {
        require_main(&window)?;
        let app = window.app_handle();
        let state = app.state::<std::sync::Arc<crate::state::CockpitState>>();
        crate::subscription::config_save::undo(app.clone(), state.inner().clone(), checkpoint).await?;
        let _ = app.emit("cockpit://ai-bridge-changed", "rollback_config");
        status().await
    }

    #[tauri::command]
    pub async fn ai_bridge_status() -> Result<AiBridgeStatus, String> {
        status().await
    }

    #[tauri::command]
    pub async fn ai_bridge_set_enabled(window: WebviewWindow, enabled: bool) -> Result<AiBridgeStatus, String> {
        require_main(&window)?;
        server::set_enabled(enabled).await?;
        status().await
    }

    #[tauri::command]
    pub async fn ai_bridge_install(window: WebviewWindow, agent: String) -> Result<String, String> {
        require_main(&window)?;
        let exe = super::exe_path()?;
        let msg = tokio::task::spawn_blocking(move || agents::install(&agent, &exe)).await.map_err(|e| e.to_string())??;
        if !server::is_enabled() {
            server::set_enabled(true).await?;
        } else {
            server::grant_write(false)?;
        }
        Ok(msg)
    }

    #[tauri::command]
    pub async fn ai_bridge_uninstall(window: WebviewWindow, agent: String) -> Result<String, String> {
        require_main(&window)?;
        server::grant_write(false)?;
        tokio::task::spawn_blocking(move || agents::uninstall(&agent)).await.map_err(|e| e.to_string())?
    }
}
