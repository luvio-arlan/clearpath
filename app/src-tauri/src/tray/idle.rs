//! Release only explicitly closed, idle surfaces. The probe tasks and helper outlive both windows.
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, EventTarget, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

const GRACE: Duration = Duration::from_secs(12);
const PANEL_GRACE: Duration = Duration::from_secs(5);
static CLOSE: AtomicU64 = AtomicU64::new(0);
static RETIRING_LAST: AtomicBool = AtomicBool::new(false);
// Wry queues destruction. Defer a concurrent reopen until the old label has been unregistered.
static RETIRING: AtomicBool = AtomicBool::new(false);
static REOPEN: Mutex<Option<Option<String>>> = Mutex::new(None);
static SAVED: Mutex<Option<Resume>> = Mutex::new(None);

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct Resume {
    tab: String,
    size: PhysicalSize<u32>,
    position: PhysicalPosition<i32>,
    maximized: bool,
}

pub(crate) fn restore(resume: Option<Resume>) {
    *SAVED.lock().unwrap_or_else(|p| p.into_inner()) = resume;
}
pub(crate) fn saved() -> Option<Resume> {
    SAVED.lock().unwrap_or_else(|p| p.into_inner()).clone()
}

fn eligible(ticket: u64, current: u64, tab: &str) -> bool {
    ticket != 0 && current == ticket && matches!(tab, "proxy" | "overview")
}

pub(super) fn ask_main(app: &AppHandle) {
    let ticket = CLOSE.fetch_add(1, SeqCst) + 1;
    let _ = app.emit_to(EventTarget::webview_window("main"), "cockpit://prepare-idle", ticket);
}

// The last native window going away requests an implicit exit in Wry.
// Consume only our own implicit exit, never an explicit quit or update.
pub(crate) fn keep_running(app: &AppHandle) -> bool {
    RETIRING_LAST.swap(false, SeqCst) && app.webview_windows().is_empty()
}

pub(crate) fn on_main_destroyed(app: &AppHandle) {
    if !RETIRING.swap(false, SeqCst) {
        return;
    }
    RETIRING_LAST.store(app.windows().is_empty(), SeqCst);
    let target = REOPEN.lock().unwrap_or_else(|p| p.into_inner()).take();
    if let Some(target) = target {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            show(&app, target);
        });
    }
}

fn retire(window: &WebviewWindow) -> bool {
    RETIRING.store(true, SeqCst);
    if window.destroy().is_ok() {
        true
    } else {
        RETIRING.store(false, SeqCst);
        crate::storage::log::record("warn", "idle window release failed");
        false
    }
}

fn defer(app: AppHandle, grace: Duration, action: impl FnOnce(&AppHandle) + Send + 'static) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(grace).await;
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || action(&handle));
    });
}

pub(crate) fn allow_main(app: AppHandle, ticket: u64, tab: String) {
    if !eligible(ticket, CLOSE.load(SeqCst), &tab) {
        return;
    }
    defer(app, GRACE, move |app| {
        if !eligible(ticket, CLOSE.load(SeqCst), &tab) {
            return;
        }
        let Some(win) = app.get_webview_window("main") else { return };
        if win.is_visible().unwrap_or(true) || win.is_fullscreen().unwrap_or(true) {
            return;
        }
        let (Ok(position), Ok(size)) = (win.outer_position(), win.inner_size()) else { return };
        let Ok(maximized) = win.is_maximized() else { return };
        let resume = Resume { tab, position, size, maximized };
        if retire(&win) {
            *SAVED.lock().unwrap_or_else(|p| p.into_inner()) = Some(resume);
        }
    });
}

pub(super) fn defer_panel(app: &AppHandle, seq: u64) {
    defer(app.clone(), PANEL_GRACE, move |app| {
        if super::POPOVER_SEQ.load(SeqCst) != seq || super::POPOVER_OPEN.load(SeqCst) {
            return;
        }
        if let Some(view) = app.get_webview("popover") {
            if view.window().is_visible().unwrap_or(true) { return; }
            if view.close().is_err() {
                crate::storage::log::record("warn", "popover webview release failed");
            } else { crate::desktop::client::retire_if_empty(app); }
        }
    });
}

pub(crate) fn show(app: &AppHandle, target: Option<String>) {
    CLOSE.fetch_add(1, SeqCst);
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if RETIRING.load(SeqCst) {
            *REOPEN.lock().unwrap_or_else(|p| p.into_inner()) = Some(target);
            return;
        }
        let existing = handle.get_webview_window("main");
        let win = if let Some(win) = existing {
            if let Some(tab) = target {
                let _ = handle.emit_to(EventTarget::webview_window("main"), "cockpit://navigate-tab", tab);
            }
            win
        } else {
            let saved = SAVED.lock().unwrap_or_else(|p| p.into_inner()).clone();
            let tab = target.as_deref().or_else(|| saved.as_ref().map(|s| s.tab.as_str())).unwrap_or("");
            let Some(win) = crate::platform::window::rebuild_main(&handle, tab) else { return };
            if let Some(Resume { position, size, maximized, .. }) = saved {
                if let Ok(Some(m)) = win.monitor_from_point(f64::from(position.x) + 60., f64::from(position.y) + 24.) {
                    let area = m.work_area();
                    if size.width <= area.size.width && size.height <= area.size.height {
                        let _ = win.set_size(size);
                        let _ = win.set_position(position);
                    }
                }
                if maximized { let _ = win.maximize(); }
            }
            win
        };
        super::present_main(&handle, &win);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_reopen_or_later_close_invalidates_approval() {
        assert!(eligible(2, 2, "proxy"));
        assert!(eligible(3, 3, "overview"));
        assert!(!eligible(0, 0, "proxy"));
        assert!(!eligible(2, 3, "proxy"));
        for tab in ["profiles", "config", "rules", "settings", "activity", ""] {
            assert!(!eligible(1, 1, tab));
        }
    }
}
