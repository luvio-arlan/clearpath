#[cfg(windows)]
use tauri::Manager;
#[cfg(windows)]
use windows_sys::Win32::{Graphics::Dwm::*, UI::Controls::MARGINS};

pub fn configure_main_window(_app: &tauri::App, _theme: &str) {
    #[cfg(windows)]
    if let Some(window) = _app.get_webview_window("main") {
        let _ = window.set_decorations(false);
        if let Ok(hwnd) = window.hwnd() {
            let margins = MARGINS {
                cxLeftWidth: 0,
                cxRightWidth: 0,
                cyTopHeight: 0,
                cyBottomHeight: 1,
            };
            unsafe {
                DwmSetWindowAttribute(
                    hwnd.0,
                    DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                    (&DWMWCP_ROUND as *const i32).cast(),
                    4,
                );
                DwmExtendFrameIntoClientArea(hwnd.0, &margins);
            }
        }
        sync_window_theme(_app.handle(), _theme);
    }
}

pub fn sync_window_theme(_app: &tauri::AppHandle, _theme: &str) {
    #[cfg(windows)]
    if let Some(hwnd) = _app.get_webview_window("main").and_then(|w| w.hwnd().ok()) {
        let dark = i32::from(_theme == "obsidian");
        unsafe {
            DwmSetWindowAttribute(
                hwnd.0,
                DWMWA_USE_IMMERSIVE_DARK_MODE as u32,
                (&dark as *const i32).cast(),
                4,
            );
        }
    }
}

pub fn load_tray_icon(_app: &tauri::App) -> tauri::Result<(tauri::image::Image<'static>, bool)> {
    #[cfg(target_os = "macos")]
    let bytes = include_bytes!("../../icons/tray-icon.png");
    #[cfg(not(target_os = "macos"))]
    let bytes = include_bytes!("../../icons/tray-icon-win.png");
    Ok((
        tauri::image::Image::from_bytes(bytes)?,
        cfg!(target_os = "macos"),
    ))
}
