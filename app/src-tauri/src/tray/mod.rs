use crate::models::{AppSettings, TelemetrySnapshot};
use crate::state::CockpitState;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Emitter, EventTarget, Manager, PhysicalPosition, WindowEvent};

mod layout;
pub use layout::*;

const POPOVER_EXIT_DURATION_MS: u64 = 185;
const HOVER_SHOW_DELAY_MS: u64 = 150;
const HOVER_HIDE_DELAY_MS: u64 = 90;

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PopoverVisibilityPayload {
    placement: String,
    open: bool,
    anchor_x: f64,
    mode: String,
}

static LAST_POPOVER_BLUR: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();
static LAST_TRAY_TITLE: OnceLock<Mutex<String>> = OnceLock::new();
static LAST_TRAY_MODE: OnceLock<Mutex<String>> = OnceLock::new();
static LAST_POPOVER_PLACEMENT: AtomicBool = AtomicBool::new(false);
static POPOVER_OPEN: AtomicBool = AtomicBool::new(false);
static SUPPRESS_NEXT_UP_OPEN: AtomicBool = AtomicBool::new(false);
static POPOVER_MODE: AtomicU8 = AtomicU8::new(0);
static POPOVER_SEQ: AtomicU64 = AtomicU64::new(0);
static HOVER_INSIDE: AtomicBool = AtomicBool::new(false);
static HOVER_SEQ: AtomicU64 = AtomicU64::new(0);
/// Anchor horizontal percentage in tenths (500 == 50.0%) so entrance always targets the tray icon.
static LAST_POPOVER_ANCHOR_X_TENTHS: AtomicU32 = AtomicU32::new(500);

fn last_blur_slot() -> &'static Mutex<Option<Instant>> {
    LAST_POPOVER_BLUR.get_or_init(|| Mutex::new(None))
}

pub fn record_popover_blur() {
    if let Ok(mut guard) = last_blur_slot().lock() {
        *guard = Some(Instant::now());
    }
}

fn was_just_blurred() -> bool {
    last_blur_slot()
        .lock()
        .ok()
        .and_then(|g| *g)
        .is_some_and(|t| t.elapsed() < Duration::from_millis(450))
}

#[cfg(target_os = "macos")]
fn apply_macos_tray_layout(tray: &tauri::tray::TrayIcon, display_mode: &str) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSFont, NSFontWeightMedium, NSTextAlignment};

    let (fixed_length, alignment) = match display_mode {
        "dot-only" => (28.0_f64, NSTextAlignment::Center),
        "rtt-only" => (84.0_f64, NSTextAlignment::Left),
        _ => (142.0_f64, NSTextAlignment::Left),
    };

    let _ = tray.with_inner_tray_icon(move |inner| {
        if let (Some(mtm), Some(status_item)) = (MainThreadMarker::new(), inner.ns_status_item()) {
            status_item.setLength(fixed_length);
            if let Some(button) = status_item.button(mtm) {
                let weight = unsafe { NSFontWeightMedium };
                let mono = NSFont::monospacedSystemFontOfSize_weight(12.0, weight);
                button.setFont(Some(&mono));
                button.setAlignment(alignment);
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
fn apply_macos_tray_layout(_tray: &tauri::tray::TrayIcon, _display_mode: &str) {}

/// `tray-icon` 0.25 highlights the status button on `rightMouseDown:` but never clears it on `rightMouseUp:`.
#[cfg(target_os = "macos")]
fn clear_macos_tray_highlight(tray: &tauri::tray::TrayIcon) {
    use objc2::MainThreadMarker;
    let _ = tray.with_inner_tray_icon(|inner| {
        if let (Some(mtm), Some(status_item)) = (MainThreadMarker::new(), inner.ns_status_item()) {
            if let Some(button) = status_item.button(mtm) {
                button.highlight(false);
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
fn clear_macos_tray_highlight(_tray: &tauri::tray::TrayIcon) {}

pub fn update_tray_title_values(
    app: &AppHandle,
    down_bps: u64,
    rtt_ms: Option<f64>,
    tray_display: &str,
) {
    let rtt_str = format_compact_rtt(rtt_ms);
    let title = match if cfg!(windows) {
        "speed-rtt"
    } else {
        tray_display
    } {
        "dot-only" => String::new(),
        "rtt-only" => format!(" {}", rtt_str),
        _ => format!(" ↓{} · {}", format_compact_bps(down_bps), rtt_str),
    };

    let mode_changed = {
        let mode_slot = LAST_TRAY_MODE.get_or_init(|| Mutex::new(String::new()));
        if let Ok(mut last_mode) = mode_slot.lock() {
            if last_mode.as_str() != tray_display {
                *last_mode = tray_display.to_string();
                true
            } else {
                false
            }
        } else {
            false
        }
    };

    // Deduplicate identical titles to avoid redundant macOS NSStatusItem redraws
    let title_changed = {
        let slot = LAST_TRAY_TITLE.get_or_init(|| Mutex::new(String::new()));
        if let Ok(mut last) = slot.lock() {
            if *last == title {
                false
            } else {
                *last = title.clone();
                true
            }
        } else {
            true
        }
    };

    if !mode_changed && !title_changed {
        return;
    }

    if let Some(tray) = app.tray_by_id("main-tray") {
        if mode_changed {
            apply_macos_tray_layout(&tray, tray_display);
        }
        if title_changed || mode_changed {
            #[cfg(not(windows))]
            let _ = tray.set_title(Some(&title));
        }
    }
}

pub fn update_tray_title(app: &AppHandle, snapshot: &TelemetrySnapshot, settings: &AppSettings) {
    let down = if snapshot.local_shield.mihomo_connected {
        snapshot.local_shield.local_down_bps
    } else {
        snapshot.xui.net_down_bps
    };
    update_tray_title_values(app, down, snapshot.rtt_ms, &settings.tray_display);
    #[cfg(windows)]
    update_tray_health_icon(app, &snapshot.health_status);
}

/// Swaps the Windows tray icon for a health-badged variant, only when the status changes.
#[cfg(windows)]
fn update_tray_health_icon(app: &AppHandle, status: &str) {
    use tauri::image::Image;
    static LAST_STATUS: Mutex<Option<String>> = Mutex::new(None);
    static BASE: OnceLock<Option<(Vec<u8>, u32, u32)>> = OnceLock::new();
    {
        let Ok(mut last) = LAST_STATUS.lock() else { return };
        if last.as_deref() == Some(status) {
            return;
        }
        *last = Some(status.to_string());
    }
    let Some((rgba, w, h)) = BASE
        .get_or_init(|| {
            Image::from_bytes(include_bytes!("../../icons/tray-icon-win.png"))
                .ok()
                .map(|img| (img.rgba().to_vec(), img.width(), img.height()))
        })
        .as_ref()
    else {
        return;
    };
    let pixels = match health_badge_rgb(status) {
        Some(rgb) => paint_health_badge(rgba, *w, *h, rgb),
        None => rgba.clone(),
    };
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_icon(Some(Image::new_owned(pixels, *w, *h)));
    }
}

pub fn hide_popover_animated(app: &AppHandle) {
    let was_open = POPOVER_OPEN.swap(false, Ordering::SeqCst);
    let seq = POPOVER_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let mode = PopoverMode::from_u8(POPOVER_MODE.load(Ordering::SeqCst));

    if let Some(pop) = app.get_webview_window("popover") {
        let anchor_x = LAST_POPOVER_ANCHOR_X_TENTHS.load(Ordering::SeqCst) as f64 / 10.0;
        let _ = app.emit_to(
            EventTarget::webview_window("popover"),
            "cockpit://popover-visibility",
            PopoverVisibilityPayload {
                placement: if LAST_POPOVER_PLACEMENT.load(Ordering::SeqCst) {
                    "bottom"
                } else {
                    "top"
                }
                .into(),
                open: false,
                anchor_x,
                mode: mode.as_str().to_string(),
            },
        );
        if !was_open && !pop.is_visible().unwrap_or(false) {
            return;
        }
        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(POPOVER_EXIT_DURATION_MS)).await;
            if POPOVER_SEQ.load(Ordering::SeqCst) == seq {
                if let Some(p) = app_clone.get_webview_window("popover") {
                    let _ = p.hide();
                }
            }
        });
    }
}

pub fn show_main_window_internal(app: &AppHandle, state: &Arc<CockpitState>) {
    #[cfg(target_os = "macos")]
    {
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    }
    hide_popover_animated(app);
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        state.wake_on_window_shown();
        let app_clone = app.clone();
        let state_clone = Arc::clone(state);
        tauri::async_runtime::spawn(async move {
            state_clone
                .push_snapshot_to_window(&app_clone, "main")
                .await;
        });
    }
}

pub fn collapse_to_tray_internal(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.hide();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    }
}

fn collect_monitors(app: &AppHandle) -> Vec<MonitorRect> {
    app.available_monitors()
        .ok()
        .into_iter()
        .flatten()
        .map(|m| {
            let pos = m.position();
            let size = m.size();
            let area = m.work_area();
            MonitorRect {
                x: pos.x as f64,
                y: pos.y as f64,
                width: size.width as f64,
                height: size.height as f64,
                work_x: area.position.x as f64,
                work_y: area.position.y as f64,
                work_w: area.size.width as f64,
                work_h: area.size.height as f64,
                scale: m.scale_factor(),
            }
        })
        .collect()
}

fn resolve_event_anchor(
    app_handle: &AppHandle,
    tray: &tauri::tray::TrayIcon,
    position: PhysicalPosition<f64>,
    rect: tauri::Rect,
) -> (f64, f64, f64, f64) {
    let monitors = collect_monitors(app_handle);
    let target_monitor = pick_monitor_for_point(&monitors, position.x, position.y)
        .and_then(|idx| monitors.get(idx));
    let scale = target_monitor
        .map(|m| m.scale)
        .or_else(|| {
            app_handle
                .get_webview_window("popover")
                .and_then(|w| w.scale_factor().ok())
        })
        .or_else(|| {
            app_handle
                .primary_monitor()
                .ok()
                .flatten()
                .map(|m| m.scale_factor())
        })
        .unwrap_or(if cfg!(target_os = "macos") { 2.0 } else { 1.0 });
    let to_tuple = |r: tauri::Rect| {
        let p = r.position.to_physical::<f64>(scale);
        let s = r.size.to_physical::<f64>(scale);
        (p.x, p.y, s.width, s.height)
    };
    let live_rect = tray.rect().ok().flatten().map(to_tuple);
    let event_rect = Some(to_tuple(rect));
    resolve_tray_anchor(live_rect, event_rect, (position.x, position.y), target_monitor)
}

#[allow(clippy::too_many_arguments)]
fn open_popover_window(
    app: &AppHandle,
    pop: &tauri::WebviewWindow,
    tray_x: f64,
    tray_y: f64,
    tray_w: f64,
    tray_h: f64,
    mode: PopoverMode,
    state: &Arc<CockpitState>,
) {
    let monitors = collect_monitors(app);
    let target_monitor = pick_monitor_for_point(&monitors, tray_x + tray_w / 2.0, tray_y + tray_h / 2.0)
        .and_then(|idx| monitors.get(idx).copied());

    let scale = target_monitor
        .map(|m| m.scale)
        .or_else(|| pop.scale_factor().ok())
        .unwrap_or(if cfg!(target_os = "macos") { 2.0 } else { 1.0 });
    let (logical_w, logical_h) = match mode {
        PopoverMode::Menu => {
            let node_count = state.nodes.try_read().map_or(1, |n| n.len());
            PopoverMode::menu_logical_size(node_count, cfg!(target_os = "macos"))
        }
        other => other.logical_size(),
    };
    let monitor_bounds = target_monitor
        .map(|m| {
            if cfg!(windows) {
                (m.work_x, m.work_y, m.work_w, m.work_h)
            } else {
                (m.x, m.y, m.width, m.height)
            }
        })
        .or_else(|| {
            pop.current_monitor().ok().flatten().map(|m| {
                let area = m.work_area();
                let pos = m.position();
                let size = m.size();
                if cfg!(windows) {
                    (
                        area.position.x as f64,
                        area.position.y as f64,
                        area.size.width as f64,
                        area.size.height as f64,
                    )
                } else {
                    (
                        pos.x as f64,
                        pos.y as f64,
                        size.width as f64,
                        size.height as f64,
                    )
                }
            })
        });
    let geom = compute_popover_geometry(
        tray_x,
        tray_y,
        tray_w,
        tray_h,
        logical_w,
        logical_h,
        scale,
        monitor_bounds,
    );

    LAST_POPOVER_PLACEMENT.store(geom.placement == PopoverPlacement::Bottom, Ordering::SeqCst);
    LAST_POPOVER_ANCHOR_X_TENTHS.store((geom.anchor_x * 10.0).round() as u32, Ordering::SeqCst);
    let seq = POPOVER_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    POPOVER_MODE.store(mode.to_u8(), Ordering::SeqCst);
    POPOVER_OPEN.store(true, Ordering::SeqCst);

    let interactive = mode != PopoverMode::Hover;
    let _ = pop.set_ignore_cursor_events(!interactive);
    let _ = pop.set_focusable(interactive);

    #[cfg(target_os = "macos")]
    {
        let logical_x = f64::from(geom.x) / scale;
        let logical_y = f64::from(geom.y) / scale;
        crate::platform::window::present_popover_macos(
            pop,
            logical_x,
            logical_y,
            logical_w,
            logical_h,
            interactive,
        );
        if interactive {
            let pop_clone = pop.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(35)).await;
                if POPOVER_SEQ.load(Ordering::SeqCst) == seq && POPOVER_OPEN.load(Ordering::SeqCst) {
                    crate::platform::window::repin_popover_frame_macos(
                        &pop_clone,
                        logical_x,
                        logical_y,
                        logical_w,
                        logical_h,
                    );
                }
            });
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = seq;
        let phys_size = tauri::PhysicalSize::new(
            (logical_w * scale).round() as u32,
            (logical_h * scale).round() as u32,
        );
        let phys_pos = PhysicalPosition::new(geom.x, geom.y);
        // Move to the target DPI before sizing; Win32 may resize again during WM_DPICHANGED.
        #[cfg(windows)]
        let _ = pop.set_position(phys_pos);
        let _ = pop.set_size(phys_size);
        #[cfg(not(windows))]
        let _ = pop.set_position(phys_pos);
        if interactive {
            let _ = pop.show();
            #[cfg(windows)]
            let _ = pop.set_size(phys_size);
            let _ = pop.set_position(phys_pos);
            crate::platform::window::invalidate_window_shadow(pop);
            let _ = pop.set_focus();
        } else {
            #[cfg(windows)]
            let _ = pop.set_size(phys_size);
            let _ = pop.set_position(phys_pos);
            crate::platform::window::show_floating_no_activate(pop);
        }
    }

    let _ = app.emit_to(
        EventTarget::webview_window("popover"),
        "cockpit://popover-visibility",
        PopoverVisibilityPayload {
            placement: geom.placement.as_str().into(),
            open: true,
            anchor_x: geom.anchor_x,
            mode: mode.as_str().to_string(),
        },
    );

    let app_clone = app.clone();
    let state_clone = Arc::clone(state);
    tauri::async_runtime::spawn(async move {
        state_clone
            .push_snapshot_to_window(&app_clone, "popover")
            .await;
    });
    if interactive {
        state.wake_on_window_shown();
    }
}

pub fn toggle_popover_at(
    app: &AppHandle,
    tray_x: f64,
    tray_y: f64,
    tray_w: f64,
    tray_h: f64,
    mode: PopoverMode,
    state: &Arc<CockpitState>,
) {
    if let Some(pop) = app.get_webview_window("popover") {
        let is_open = POPOVER_OPEN.load(Ordering::SeqCst);
        let current_mode = PopoverMode::from_u8(POPOVER_MODE.load(Ordering::SeqCst));

        if is_open && current_mode == mode {
            hide_popover_animated(app);
            return;
        }
        if !is_open && was_just_blurred() && current_mode == mode {
            return;
        }

        open_popover_window(app, &pop, tray_x, tray_y, tray_w, tray_h, mode, state);
    }
}

fn show_hover_preview_at(
    app: &AppHandle,
    tray_x: f64,
    tray_y: f64,
    tray_w: f64,
    tray_h: f64,
    state: &Arc<CockpitState>,
) {
    let is_open = POPOVER_OPEN.load(Ordering::SeqCst);
    let current_mode = PopoverMode::from_u8(POPOVER_MODE.load(Ordering::SeqCst));
    let inside = HOVER_INSIDE.load(Ordering::SeqCst);
    if !should_show_hover(is_open, current_mode, inside) {
        return;
    }
    if let Some(pop) = app.get_webview_window("popover") {
        open_popover_window(
            app,
            &pop,
            tray_x,
            tray_y,
            tray_w,
            tray_h,
            PopoverMode::Hover,
            state,
        );
    }
}

pub fn setup_tray_and_windows(app: &App, state: Arc<CockpitState>) -> tauri::Result<()> {
    let (tray_icon, template) = crate::platform::window::load_tray_icon(app)?;
    let state_for_tray = Arc::clone(&state);

    let settings = state.settings.try_read().ok();
    let initial_mode = settings
        .as_ref()
        .map_or("speed-rtt", |s| s.tray_display.as_str());
    let initial_title = match initial_mode {
        "dot-only" => "",
        "rtt-only" => "  ··· ",
        _ => " ↓0.0K ·  ··· ",
    };

    let tray = TrayIconBuilder::with_id("main-tray")
        .icon(tray_icon)
        .icon_as_template(template)
        .title(initial_title)
        .on_tray_icon_event(move |tray, event| match event {
            TrayIconEvent::Enter { position, rect, .. } => {
                HOVER_INSIDE.store(true, Ordering::SeqCst);
                let is_open = POPOVER_OPEN.load(Ordering::SeqCst);
                let current_mode = PopoverMode::from_u8(POPOVER_MODE.load(Ordering::SeqCst));
                if !should_show_hover(is_open, current_mode, true) {
                    return;
                }
                let seq = HOVER_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
                let app_handle = tray.app_handle().clone();
                let (ax, ay, aw, ah) = resolve_event_anchor(&app_handle, tray, position, rect);
                let state_clone = Arc::clone(&state_for_tray);
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(HOVER_SHOW_DELAY_MS)).await;
                    if HOVER_SEQ.load(Ordering::SeqCst) == seq {
                        show_hover_preview_at(&app_handle, ax, ay, aw, ah, &state_clone);
                    }
                });
            }
            TrayIconEvent::Leave { .. } => {
                HOVER_INSIDE.store(false, Ordering::SeqCst);
                let seq = HOVER_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
                let is_open = POPOVER_OPEN.load(Ordering::SeqCst);
                let current_mode = PopoverMode::from_u8(POPOVER_MODE.load(Ordering::SeqCst));
                if is_open && current_mode == PopoverMode::Hover {
                    let app_handle = tray.app_handle().clone();
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(Duration::from_millis(HOVER_HIDE_DELAY_MS)).await;
                        if HOVER_SEQ.load(Ordering::SeqCst) == seq
                            && PopoverMode::from_u8(POPOVER_MODE.load(Ordering::SeqCst))
                                == PopoverMode::Hover
                        {
                            hide_popover_animated(&app_handle);
                        }
                    });
                }
            }
            TrayIconEvent::Click {
                button,
                button_state,
                position,
                rect,
                ..
            } => {
                HOVER_INSIDE.store(false, Ordering::SeqCst);
                HOVER_SEQ.fetch_add(1, Ordering::SeqCst);
                let mode = match button {
                    MouseButton::Left => PopoverMode::Hud,
                    MouseButton::Right => PopoverMode::Menu,
                    _ => return,
                };
                let app_handle = tray.app_handle();

                match button_state {
                    MouseButtonState::Down => {
                        let is_open = POPOVER_OPEN.load(Ordering::SeqCst);
                        let current_mode = PopoverMode::from_u8(POPOVER_MODE.load(Ordering::SeqCst));
                        let suppress =
                            should_suppress_on_down(is_open, was_just_blurred(), current_mode, mode);
                        SUPPRESS_NEXT_UP_OPEN.store(suppress, Ordering::SeqCst);
                        if suppress && is_open {
                            hide_popover_animated(app_handle);
                        }
                        return;
                    }
                    MouseButtonState::Up => {
                        if button == MouseButton::Right {
                            clear_macos_tray_highlight(tray);
                        }
                        if SUPPRESS_NEXT_UP_OPEN.swap(false, Ordering::SeqCst) {
                            return;
                        }
                    }
                }

                let (ax, ay, aw, ah) = resolve_event_anchor(app_handle, tray, position, rect);
                toggle_popover_at(app_handle, ax, ay, aw, ah, mode, &state_for_tray);
            }
            _ => {}
        })
        .build(app)?;

    if let Ok(mut last_mode) = LAST_TRAY_MODE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
    {
        initial_mode.clone_into(&mut last_mode);
    }
    apply_macos_tray_layout(&tray, initial_mode);
    drop(settings);

    if let Some(main_win) = app.get_webview_window("main") {
        let handle = app.handle().clone();
        main_win.on_window_event(move |event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                collapse_to_tray_internal(&handle);
            }
        });
    }

    if let Some(pop_win) = app.get_webview_window("popover") {
        let _ = pop_win.set_shadow(true);
        #[cfg(target_os = "macos")]
        let _ = pop_win.set_visible_on_all_workspaces(true);
        let handle = app.handle().clone();
        pop_win.on_window_event(move |event| {
            if let WindowEvent::Focused(false) = event {
                if PopoverMode::from_u8(POPOVER_MODE.load(Ordering::SeqCst)) != PopoverMode::Hover {
                    record_popover_blur();
                    hide_popover_animated(&handle);
                }
            }
        });
    }

    Ok(())
}
