use crate::state::CockpitState;
use crate::tray;
use std::sync::Arc;
use tauri::{AppHandle, State};

const NAV_TABS: [&str; 13] = [
    "overview", "proxy", "rules", "activity", "config", "network", "profiles", "ipcare", "wifi", "users", "audit", "shield", "settings",
];

#[tauri::command]
pub fn open_main_tab(tab: String, app: AppHandle, state: State<'_, Arc<CockpitState>>) {
    let target = if NAV_TABS.contains(&tab.as_str()) {
        tab
    } else {
        "proxy".to_string()
    };
    tray::idle::show(&app, &state, Some(target));
}

#[tauri::command]
pub fn approve_idle_release(window: tauri::WebviewWindow, app: AppHandle, ticket: u64, tab: String) {
    if window.label() == "main" {
        tray::idle::allow_main(app, ticket, tab);
    }
}

#[tauri::command]
pub fn collapse_to_tray(app: AppHandle) {
    tray::collapse_to_tray_internal(&app);
}

#[tauri::command]
pub(crate) fn popover_visibility() -> tray::PopoverVisibilityPayload {
    tray::current_visibility()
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

#[tauri::command]
pub fn report_first_paint(app: tauri::AppHandle, view: String) {
    crate::smoke::on_first_paint(&app, &view);
}

#[tauri::command]
pub fn record_ui_error(scope: String, message: String) -> Result<(), String> {
    crate::storage::log::record_ui(&scope, &message)
}
