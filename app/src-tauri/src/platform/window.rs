use std::sync::atomic::{AtomicU8, Ordering};
use tauri::window::{Color, Effect, EffectsBuilder};
#[cfg(target_os = "macos")]
use tauri::window::EffectState;
use tauri::{App, AppHandle, Manager, Theme, WebviewWindow};

#[cfg(windows)]
use windows_sys::Win32::{
    Graphics::Dwm::*,
    UI::{
        Controls::MARGINS,
        WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE},
    },
};

const POPOVER_GLASS_RADIUS: f64 = 20.0;
const CLEAR_GLASS_THRESHOLD: u8 = 60;
static APPLIED_APPEARANCE_KEY: AtomicU8 = AtomicU8::new(u8::MAX);

fn appearance_key(theme: &str, glass_transparency: u8) -> u8 {
    let dark = u8::from(theme == "obsidian");
    let clear = u8::from(glass_transparency >= CLEAR_GLASS_THRESHOLD);
    (dark << 1) | clear
}

fn apply_glass_surface(window: &WebviewWindow, theme: &str, glass_transparency: u8, radius: Option<f64>) {
    let _ = window.set_background_color(Some(Color(0, 0, 0, 0)));
    let _ = window.set_theme(Some(if theme == "obsidian" {
        Theme::Dark
    } else {
        Theme::Light
    }));

    #[cfg(target_os = "macos")]
    {
        let primary = if glass_transparency >= CLEAR_GLASS_THRESHOLD {
            Effect::LiquidGlassClear
        } else {
            Effect::LiquidGlassRegular
        };
        let fallback = if radius.is_some() {
            Effect::HudWindow
        } else {
            Effect::UnderWindowBackground
        };
        let mut builder = EffectsBuilder::new()
            .effects([primary, fallback])
            .state(EffectState::Active)
            .interactive(true);
        if let Some(r) = radius {
            builder = builder.radius(r);
        }
        let _ = window.set_effects(builder.build());
    }

    #[cfg(windows)]
    {
        let _ = radius;
        let _ = glass_transparency;
        if let Ok(hwnd) = window.hwnd() {
            let dark = i32::from(theme == "obsidian");
            let margins = MARGINS {
                cxLeftWidth: -1,
                cxRightWidth: -1,
                cyTopHeight: -1,
                cyBottomHeight: -1,
            };
            unsafe {
                let _ = DwmSetWindowAttribute(
                    hwnd.0,
                    DWMWA_USE_IMMERSIVE_DARK_MODE as u32,
                    (&dark as *const i32).cast(),
                    4,
                );
                let _ = DwmSetWindowAttribute(
                    hwnd.0,
                    DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                    (&DWMWCP_ROUND as *const i32).cast(),
                    4,
                );
                let _ = DwmExtendFrameIntoClientArea(hwnd.0, &margins);
            }
        }
        let _ = window.set_effects(EffectsBuilder::new().effect(Effect::Acrylic).build());
    }

    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (theme, glass_transparency, radius);
    }
}

pub fn configure_main_window(app: &App, theme: &str, glass_transparency: u8) {
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(windows)]
        let _ = window.set_decorations(false);
        apply_glass_surface(&window, theme, glass_transparency, None);
    }
    if let Some(pop) = app.get_webview_window("popover") {
        apply_glass_surface(&pop, theme, glass_transparency, Some(POPOVER_GLASS_RADIUS));
    }
    APPLIED_APPEARANCE_KEY.store(appearance_key(theme, glass_transparency), Ordering::SeqCst);
}

pub fn sync_window_appearance(app: &AppHandle, theme: &str, glass_transparency: u8) {
    let key = appearance_key(theme, glass_transparency);
    if APPLIED_APPEARANCE_KEY.swap(key, Ordering::SeqCst) == key {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        apply_glass_surface(&window, theme, glass_transparency, None);
    }
    if let Some(pop) = app.get_webview_window("popover") {
        apply_glass_surface(&pop, theme, glass_transparency, Some(POPOVER_GLASS_RADIUS));
        invalidate_window_shadow(&pop);
    }
}

pub fn invalidate_window_shadow(window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        let win = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Ok(ptr) = win.ns_window() {
                if !ptr.is_null() {
                    let ns_win = unsafe { &*(ptr as *const objc2_app_kit::NSWindow) };
                    ns_win.setOpaque(false);
                    ns_win.invalidateShadow();
                }
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
    }
}

pub fn show_floating_no_activate(window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        let win = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Ok(ptr) = win.ns_window() {
                if !ptr.is_null() {
                    let ns_win = unsafe { &*(ptr as *const objc2_app_kit::NSWindow) };
                    ns_win.setOpaque(false);
                    ns_win.invalidateShadow();
                    ns_win.orderFrontRegardless();
                }
            }
        });
    }
    #[cfg(windows)]
    {
        if let Ok(hwnd) = window.hwnd() {
            unsafe {
                ShowWindow(hwnd.0, SW_SHOWNOACTIVATE);
            }
        } else {
            let _ = window.show();
        }
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = window.show();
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appearance_key_distinguishes_theme_and_clear_threshold() {
        assert_ne!(appearance_key("titanium", 52), appearance_key("obsidian", 52));
        assert_eq!(appearance_key("titanium", 30), appearance_key("titanium", 59));
        assert_ne!(appearance_key("titanium", 59), appearance_key("titanium", 60));
        assert_eq!(appearance_key("obsidian", 60), appearance_key("obsidian", 85));
    }
}
