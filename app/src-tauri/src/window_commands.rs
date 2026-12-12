use crate::state::CockpitState;
use crate::tray;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, EventTarget, State};

const NAV_TABS: [&str; 10] = [
    "overview", "proxy", "network", "profiles", "ipcare", "wifi", "users", "audit", "shield", "settings",
];

#[tauri::command]
pub fn open_main_window(app: AppHandle, state: State<'_, Arc<CockpitState>>) {
    tray::show_main_window_internal(&app, &state);
    state.wake_on_window_shown();
}

#[tauri::command]
pub fn open_main_tab(tab: String, app: AppHandle, state: State<'_, Arc<CockpitState>>) {
    let target = if NAV_TABS.contains(&tab.as_str()) {
        tab
    } else {
        "overview".to_string()
    };
    tray::show_main_window_internal(&app, &state);
    let _ = app.emit_to(
        EventTarget::webview_window("main"),
        "cockpit://navigate-tab",
        target,
    );
    state.wake_on_window_shown();
}

#[tauri::command]
pub fn collapse_to_tray(app: AppHandle) {
    tray::collapse_to_tray_internal(&app);
}

#[tauri::command]
pub fn hide_popover(app: AppHandle) {
    tray::hide_popover_animated(&app);
}

#[tauri::command]
pub fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub fn play_ui_sound(cue: String, app: AppHandle) -> Result<bool, String> {
    crate::platform::sound::play(&app, &cue)
}
