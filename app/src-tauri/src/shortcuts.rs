use crate::engine::commands::{engine_set_mode, engine_start, engine_stop};
use crate::engine::models::EnginePhase;
use crate::state::CockpitState;
use std::sync::Arc;
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};
use tauri_plugin_notification::NotificationExt;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Action {
    ToggleProxy,
    ToggleMode,
    ShowMain,
}

/// 固定组合键：三键组合避开常见 App 快捷键；前端设置页展示同一份清单。
const BINDINGS: [(&str, Action); 3] = [
    ("CmdOrCtrl+Alt+P", Action::ToggleProxy),
    ("CmdOrCtrl+Alt+G", Action::ToggleMode),
    ("CmdOrCtrl+Alt+C", Action::ShowMain),
];

fn action_of(shortcut: &Shortcut) -> Option<Action> {
    BINDINGS
        .iter()
        .find(|(keys, _)| keys.parse::<Shortcut>().is_ok_and(|s| s.id() == shortcut.id()))
        .map(|(_, a)| *a)
}

fn notify(app: &AppHandle, body: &str) {
    let _ = app.notification().builder().title("Clearpath").body(body).show();
}

async fn run(app: AppHandle, action: Action) {
    let Some(state) = app.try_state::<Arc<CockpitState>>().map(|s| Arc::clone(&s)) else { return };
    if action == Action::ShowMain {
        crate::tray::show_main_window_internal(&app, &state);
        return;
    }
    let status = state.engine.snapshot().await;
    let running = status.phase == EnginePhase::Running;
    let result = match action {
        Action::ToggleProxy if running => engine_stop(app.clone(), app.state()).await.map(|_| "代理已关闭".to_string()),
        Action::ToggleProxy => engine_start(None, app.clone(), app.state()).await.map(|_| "代理已开启".to_string()),
        Action::ToggleMode => {
            let next = if status.mode == "global" { "rule" } else { "global" };
            engine_set_mode(next.into(), app.clone(), app.state())
                .await
                .map(|_| if next == "global" { "已切到全局模式".to_string() } else { "已切到规则模式".to_string() })
        }
        Action::ShowMain => return,
    };
    match result {
        Ok(msg) => notify(&app, &msg),
        Err(err) => notify(&app, &format!("快捷键操作失败：{err}")),
    }
}

pub fn on_shortcut(app: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
    if event.state() != ShortcutState::Pressed {
        return;
    }
    if let Some(action) = action_of(shortcut) {
        tauri::async_runtime::spawn(run(app.clone(), action));
    }
}

/// 按设置注册或注销全部快捷键；被其他 App 占用的组合跳过并记日志。
pub fn apply(app: &AppHandle, enabled: bool) {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    if !enabled {
        return;
    }
    for (keys, _) in BINDINGS {
        if let Err(e) = gs.register(keys) {
            crate::storage::log::record("warn", &format!("global shortcut {keys} unavailable: {e}"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bindings_parse_and_map_back_to_actions() {
        for (keys, action) in BINDINGS {
            let s: Shortcut = keys.parse().unwrap();
            assert_eq!(action_of(&s), Some(action));
        }
        assert_eq!(action_of(&"CmdOrCtrl+Alt+X".parse().unwrap()), None);
    }
}
