use crate::models::{AppSettings, TelemetrySnapshot};
use crate::state::CockpitState;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Emitter, EventTarget, Manager, PhysicalPosition, WindowEvent};

const POPOVER_EXIT_DURATION_MS: u64 = 215;
const HUD_LOGICAL_WIDTH: f64 = 420.0;
const HUD_LOGICAL_HEIGHT: f64 = 520.0;
const MENU_LOGICAL_WIDTH: f64 = 360.0;
const MENU_LOGICAL_HEIGHT: f64 = 416.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PopoverMode {
    Hud,
    Menu,
}

impl PopoverMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Hud => "hud",
            Self::Menu => "menu",
        }
    }

    fn from_u8(raw: u8) -> Self {
        if raw == 1 {
            Self::Menu
        } else {
            Self::Hud
        }
    }

    fn to_u8(self) -> u8 {
        match self {
            Self::Hud => 0,
            Self::Menu => 1,
        }
    }

    pub fn logical_size(self) -> (f64, f64) {
        match self {
            Self::Hud => (HUD_LOGICAL_WIDTH, HUD_LOGICAL_HEIGHT),
            Self::Menu => (MENU_LOGICAL_WIDTH, MENU_LOGICAL_HEIGHT),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PopoverPlacement {
    Top,
    Bottom,
}
impl PopoverPlacement {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Top => "top",
            Self::Bottom => "bottom",
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PopoverGeometry {
    pub x: i32,
    pub y: i32,
    pub anchor_x: f64,
    pub placement: PopoverPlacement,
}
#[allow(clippy::too_many_arguments)]
pub fn compute_popover_geometry(
    tray_x: f64,
    tray_y: f64,
    tray_w: f64,
    tray_h: f64,
    logical_w: f64,
    logical_h: f64,
    scale: f64,
    monitor_bounds: Option<(f64, f64, f64, f64)>,
) -> PopoverGeometry {
    let (width, height) = (logical_w * scale, logical_h * scale);
    let center = tray_x + tray_w / 2.;
    let (min_x, min_y, w, h) = monitor_bounds.unwrap_or((0., 0., f64::INFINITY, f64::INFINITY));
    let x = (center - width / 2.).clamp(min_x, (min_x + w - width).max(min_x));
    let bottom = tray_y + tray_h / 2. > min_y + h / 2.;
    let y = if bottom {
        tray_y - height
    } else {
        tray_y + tray_h
    };
    PopoverGeometry {
        x: x.round() as i32,
        y: y.clamp(min_y, (min_y + h - height).max(min_y)).round() as i32,
        anchor_x: ((center - x) * 100. / width).clamp(14., 86.),
        placement: if bottom {
            PopoverPlacement::Bottom
        } else {
            PopoverPlacement::Top
        },
    }
}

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
/// Anchor horizontal percentage in tenths (500 == 50.0%) so suction-in always targets the tray icon.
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

/// Pure toggle decision evaluated on `MouseButtonState::Down`:
/// on macOS, clicking the menu bar icon blurs the popover on MouseDown, and a slow click
/// (>280ms) used to outlast `was_just_blurred()` and re-open the popover on MouseUp.
/// Remembering suppression on MouseDown guarantees that clicking the tray icon while
/// the same popover mode is open (or just blurred by this press) always dismisses cleanly.
fn should_suppress_on_down(
    is_open: bool,
    just_blurred: bool,
    current_mode: PopoverMode,
    clicked_mode: PopoverMode,
) -> bool {
    current_mode == clicked_mode && (is_open || just_blurred)
}

/// Fixed 4-character compact throughput string (`0.0K`, ` 48K`, `512K`, `6.4M`, ` 24M`)
/// so the macOS menu bar title never shifts horizontally as speed fluctuates.
pub fn format_compact_bps(bps: u64) -> String {
    let gb = bps as f64 / (1024.0 * 1024.0 * 1024.0);
    if gb >= 0.995 {
        return format!("{:.1}G", gb.min(9.9));
    }
    let mb = bps as f64 / (1024.0 * 1024.0);
    if mb >= 9.95 {
        return format!("{:>3.0}M", mb.min(999.0));
    }
    if mb >= 0.995 {
        return format!("{:.1}M", mb);
    }
    let kb = bps as f64 / 1024.0;
    if kb >= 9.95 {
        return format!("{:>3.0}K", kb.min(999.0));
    }
    format!("{:.1}K", kb)
}

/// Fixed 5-character compact RTT string (` 45ms`, `213ms`, `1.2s `, `  OFF`).
pub fn format_compact_rtt(rtt_ms: Option<f64>) -> String {
    match rtt_ms {
        Some(r) if r >= 999.5 => format!("{:.1}s ", (r / 1000.0).min(9.9)),
        Some(r) => format!("{:>3.0}ms", r.max(0.0)),
        None => "  OFF".to_string(),
    }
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
            #[cfg(windows)]
            let _ = tray.set_tooltip(Some(format!("Clearpath\n{}", title.trim())));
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

        let target_monitor = app.available_monitors().ok().and_then(|monitors| {
            monitors.into_iter().find(|m| {
                let pos = m.position();
                let size = m.size();
                let x_ok = tray_x >= pos.x as f64 && tray_x < (pos.x + size.width as i32) as f64;
                let y_ok = tray_y >= pos.y as f64 && tray_y < (pos.y + size.height as i32) as f64;
                x_ok && y_ok
            })
        });

        let scale = target_monitor
            .as_ref()
            .map(|m| m.scale_factor())
            .or_else(|| pop.scale_factor().ok())
            .unwrap_or(2.0);
        let (logical_w, logical_h) = mode.logical_size();
        let monitor_bounds = target_monitor
            .or_else(|| pop.current_monitor().ok().flatten())
            .map(|m| {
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
        POPOVER_SEQ.fetch_add(1, Ordering::SeqCst);
        POPOVER_MODE.store(mode.to_u8(), Ordering::SeqCst);
        POPOVER_OPEN.store(true, Ordering::SeqCst);

        let phys_size = tauri::PhysicalSize::new(
            (logical_w * scale).round() as u32,
            (logical_h * scale).round() as u32,
        );
        let _ = pop.set_position(PhysicalPosition::new(geom.x, geom.y));
        let _ = pop.set_size(phys_size);
        #[cfg(windows)]
        let _ = pop.set_position(PhysicalPosition::new(geom.x, geom.y));
        let _ = pop.show();
        let _ = pop.set_focus();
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
        state.poll_wake.notify_one();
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
        .tooltip("Clearpath")
        .on_tray_icon_event(move |tray, event| {
            if let TrayIconEvent::Click {
                button,
                button_state,
                rect,
                ..
            } = event
            {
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
                        if SUPPRESS_NEXT_UP_OPEN.swap(false, Ordering::SeqCst) {
                            return;
                        }
                    }
                }

                let fallback_scale = app_handle
                    .get_webview_window("popover")
                    .and_then(|w| w.scale_factor().ok())
                    .or_else(|| {
                        app_handle
                            .primary_monitor()
                            .ok()
                            .flatten()
                            .map(|m| m.scale_factor())
                    })
                    .unwrap_or(if cfg!(target_os = "macos") { 2.0 } else { 1.0 });
                let raw_pos = rect.position.to_physical::<f64>(fallback_scale);
                let scale = app_handle
                    .available_monitors()
                    .ok()
                    .and_then(|monitors| {
                        monitors.into_iter().find(|m| {
                            let p = m.position();
                            let s = m.size();
                            raw_pos.x >= p.x as f64
                                && raw_pos.x < (p.x + s.width as i32) as f64
                                && raw_pos.y >= p.y as f64
                                && raw_pos.y < (p.y + s.height as i32) as f64
                        })
                    })
                    .map(|m| m.scale_factor())
                    .unwrap_or(fallback_scale);
                let pos = rect.position.to_physical::<f64>(scale);
                let size = rect.size.to_physical::<f64>(scale);
                toggle_popover_at(
                    app_handle,
                    pos.x,
                    pos.y,
                    size.width,
                    size.height,
                    mode,
                    &state_for_tray,
                );
            }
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
        let _ = pop_win.set_shadow(false);
        let handle = app.handle().clone();
        pop_win.on_window_event(move |event| {
            if let WindowEvent::Focused(false) = event {
                record_popover_blur();
                hide_popover_animated(&handle);
            }
        });
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        compute_popover_geometry, format_compact_bps, format_compact_rtt, should_suppress_on_down,
        PopoverMode,
    };

    #[test]
    fn formats_fixed_width_compact_bandwidth_and_rtt() {
        let speeds = [
            (0, "0.0K"),
            (512, "0.5K"),
            (2048, "2.0K"),
            (48 * 1024, " 48K"),
            (512 * 1024, "512K"),
            (6 * 1024 * 1024, "6.0M"),
            (24 * 1024 * 1024, " 24M"),
        ];
        for (bps, expected) in speeds {
            let formatted = format_compact_bps(bps);
            assert_eq!(formatted, expected);
            assert_eq!(formatted.chars().count(), 4);
        }

        let rtts = [
            (Some(45.0), " 45ms"),
            (Some(213.4), "213ms"),
            (Some(1200.0), "1.2s "),
            (None, "  OFF"),
        ];
        for (rtt, expected) in rtts {
            let formatted = format_compact_rtt(rtt);
            assert_eq!(formatted, expected);
            assert_eq!(formatted.chars().count(), 5);
        }
    }

    #[test]
    fn popover_modes_define_distinct_sizes_and_labels() {
        assert_eq!(PopoverMode::Hud.as_str(), "hud");
        assert_eq!(PopoverMode::Menu.as_str(), "menu");
        assert_eq!(PopoverMode::Hud.logical_size(), (420.0, 520.0));
        assert_eq!(PopoverMode::Menu.logical_size(), (360.0, 416.0));
    }

    #[test]
    fn computes_centered_and_edge_clamped_popover_geometry() {
        let (menu_w, menu_h) = PopoverMode::Menu.logical_size();
        // Centered tray icon on a 3024px-wide Retina display (scale 2.0 -> pop_w = 720)
        let centered = compute_popover_geometry(
            1800.0,
            0.0,
            280.0,
            48.0,
            menu_w,
            menu_h,
            2.0,
            Some((0.0, 0., 3024.0, 1964.)),
        );
        assert_eq!(centered.x, 1580);
        assert_eq!(centered.y, 48);
        assert_eq!(centered.placement.as_str(), "top");
        assert!((centered.anchor_x - 50.0).abs() < 0.01);

        // Near right edge: clamped within monitor width, anchor shifts toward right side
        let right_edge = compute_popover_geometry(
            2920.0,
            0.0,
            80.0,
            48.0,
            menu_w,
            menu_h,
            2.0,
            Some((0.0, 0., 3024.0, 1964.)),
        );
        assert_eq!(right_edge.x, 2304);
        assert!(right_edge.anchor_x > 80.0 && right_edge.anchor_x <= 86.0);
    }
    #[test]
    fn bottom_taskbar_and_negative_origin() {
        for (left, width, height, scale) in [(0., 1920., 1080., 1.), (-3840., 3840., 2160., 1.5)] {
            let g = compute_popover_geometry(
                left,
                height - 40.,
                24.,
                24.,
                420.,
                520.,
                scale,
                Some((left, 0., width, height)),
            );
            assert_eq!(g.y, (height - 40. - 520. * scale) as i32);
            assert_eq!(g.x, left as i32);
            assert_eq!(g.anchor_x, 14.);
            assert_eq!(g.placement.as_str(), "bottom");
        }
    }

    #[test]
    fn tray_click_down_suppresses_bounce_back_reopen() {
        // Clicking tray while same popover is open -> suppress reopen on Up
        assert!(should_suppress_on_down(
            true,
            false,
            PopoverMode::Hud,
            PopoverMode::Hud
        ));
        // Clicking tray right after macOS Focus(false) fired on MouseDown -> suppress reopen on Up
        assert!(should_suppress_on_down(
            false,
            true,
            PopoverMode::Hud,
            PopoverMode::Hud
        ));
        // Clicking tray when closed and not just blurred -> allow open on Up
        assert!(!should_suppress_on_down(
            false,
            false,
            PopoverMode::Hud,
            PopoverMode::Hud
        ));
        // Switching modes (Right-click Menu -> Left-click Hud) -> allow switching on Up
        assert!(!should_suppress_on_down(
            true,
            true,
            PopoverMode::Menu,
            PopoverMode::Hud
        ));
    }
}
