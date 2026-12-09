//! Pure tray/popover layout math and fixed-width menu bar formatters (unit-tested, no Tauri runtime).

const HUD_LOGICAL_WIDTH: f64 = 408.0;
/// 468 + engine row (54) + one gap-2.5 (8.125 @ 13px root), rounded: chart keeps its 201px.
const HUD_LOGICAL_HEIGHT: f64 = 530.0;
const MENU_LOGICAL_WIDTH: f64 = 344.0;
const MENU_LOGICAL_HEIGHT: f64 = 256.0;
const HOVER_LOGICAL_WIDTH: f64 = 344.0;
const HOVER_LOGICAL_HEIGHT: f64 = 150.0;
const POPOVER_TRAY_GAP_LOGICAL: f64 = 6.0;
const POPOVER_EDGE_MARGIN_LOGICAL: f64 = 8.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MonitorRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub work_x: f64,
    pub work_y: f64,
    pub work_w: f64,
    pub work_h: f64,
    pub scale: f64,
}

/// Picks the monitor containing `(px, py)`, falling back to the nearest monitor on edge/notch rounding.
pub fn pick_monitor_for_point(monitors: &[MonitorRect], px: f64, py: f64) -> Option<usize> {
    if monitors.is_empty() {
        return None;
    }
    if let Some(idx) = monitors.iter().position(|m| {
        px >= m.x && px < m.x + m.width && py >= m.y && py < m.y + m.height
    }) {
        return Some(idx);
    }
    monitors
        .iter()
        .enumerate()
        .min_by(|(_, a), (_, b)| {
            let dist_sq = |m: &MonitorRect| {
                let cx = px.clamp(m.x, (m.x + m.width).max(m.x));
                let cy = py.clamp(m.y, (m.y + m.height).max(m.y));
                (px - cx).powi(2) + (py - cy).powi(2)
            };
            dist_sq(a).total_cmp(&dist_sq(b))
        })
        .map(|(i, _)| i)
}

/// Validates tray icon rects against the live click position and falls back to `click_pos`
/// when macOS/Windows reports a stale `(0, 0)` or wrong-display rect.
pub fn resolve_tray_anchor(
    tray_rect: Option<(f64, f64, f64, f64)>,
    event_rect: Option<(f64, f64, f64, f64)>,
    click_pos: (f64, f64),
    monitor: Option<&MonitorRect>,
) -> (f64, f64, f64, f64) {
    let scale = monitor.map_or(1.0, |m| m.scale.max(0.5));
    let (px, py) = click_pos;
    let is_valid = |r: (f64, f64, f64, f64)| -> bool {
        let (x, y, w, h) = r;
        if !x.is_finite() || !y.is_finite() || !w.is_finite() || !h.is_finite() {
            return false;
        }
        if w <= 0.0 || h <= 0.0 {
            return false;
        }
        if !px.is_finite() || !py.is_finite() {
            return true;
        }
        let dx = if px < x { x - px } else if px > x + w { px - (x + w) } else { 0.0 };
        let dy = if py < y { y - py } else if py > y + h { py - (y + h) } else { 0.0 };
        // Reject rects displaced more than 24pt from the live click so a stale NSStatusBarWindow
        // frame can never yank the popover rightward across the menu bar.
        dx <= 24.0 * scale && dy <= 48.0 * scale
    };

    if let Some(r) = tray_rect.filter(|&r| is_valid(r)) {
        return r;
    }
    if let Some(r) = event_rect.filter(|&r| is_valid(r)) {
        return r;
    }

    let w = 28.0 * scale;
    let h = monitor
        .map(|m| m.work_y - m.y)
        .filter(|&bar| bar > 0.0)
        .map_or(24.0 * scale, |bar| bar.clamp(24.0 * scale, 48.0 * scale));
    let x = if px.is_finite() { px - w / 2.0 } else { 0.0 };
    let y = match monitor {
        Some(m) if py.is_finite() && py <= m.y + m.height / 2.0 => m.y,
        _ if py.is_finite() => py - h / 2.0,
        _ => 0.0,
    };
    (x, y, w, h)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PopoverMode {
    Hud,
    Menu,
    Hover,
}

impl PopoverMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Hud => "hud",
            Self::Menu => "menu",
            Self::Hover => "hover",
        }
    }

    pub(super) fn from_u8(raw: u8) -> Self {
        match raw {
            1 => Self::Menu,
            2 => Self::Hover,
            _ => Self::Hud,
        }
    }

    pub(super) fn to_u8(self) -> u8 {
        match self {
            Self::Hud => 0,
            Self::Menu => 1,
            Self::Hover => 2,
        }
    }

    pub fn logical_size(self) -> (f64, f64) {
        match self {
            Self::Hud => (HUD_LOGICAL_WIDTH, HUD_LOGICAL_HEIGHT),
            Self::Menu => (MENU_LOGICAL_WIDTH, MENU_LOGICAL_HEIGHT),
            Self::Hover => (HOVER_LOGICAL_WIDTH, HOVER_LOGICAL_HEIGHT),
        }
    }

    /// Heights track the rendered TrayContextMenu (13px root rem); node chips cap at two rows and scroll.
    pub fn menu_logical_size(node_count: usize, supports_tray_title: bool) -> (f64, f64) {
        let base = if supports_tray_title { MENU_LOGICAL_HEIGHT } else { 222.0 };
        let rows = if node_count > 1 { node_count.div_ceil(3).min(2) as f64 } else { 0.0 };
        let chips = if rows > 0.0 { 18.0 + rows * 20.0 + (rows - 1.0) * 5.0 } else { 0.0 };
        (MENU_LOGICAL_WIDTH, base + chips)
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
    let gap = POPOVER_TRAY_GAP_LOGICAL * scale;
    let margin = POPOVER_EDGE_MARGIN_LOGICAL * scale;
    let center = tray_x + tray_w / 2.;
    let (min_x, min_y, w, h) = monitor_bounds.unwrap_or((0., 0., f64::INFINITY, f64::INFINITY));
    let left_bound = if w.is_finite() { min_x + margin } else { min_x };
    let right_bound = if w.is_finite() {
        (min_x + w - width - margin).max(left_bound)
    } else {
        f64::INFINITY
    };
    let x = (center - width / 2.).clamp(left_bound, right_bound);
    let bottom = tray_y + tray_h / 2. > min_y + h / 2.;
    let y = if bottom {
        tray_y - height - gap
    } else {
        tray_y + tray_h + gap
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

pub(super) fn should_show_hover(is_open: bool, current_mode: PopoverMode, hover_inside: bool) -> bool {
    hover_inside && (!is_open || current_mode == PopoverMode::Hover)
}

/// Pure toggle decision evaluated on `MouseButtonState::Down`:
/// on macOS, clicking the menu bar icon blurs the popover on MouseDown, and a slow click
/// (>280ms) used to outlast `was_just_blurred()` and re-open the popover on MouseUp.
/// Remembering suppression on MouseDown guarantees that clicking the tray icon while
/// the same popover mode is open (or just blurred by this press) always dismisses cleanly.
pub(super) fn should_suppress_on_down(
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

/// Health dot colour for the Windows tray badge (`None` = plain icon: demo / unknown).
#[cfg_attr(not(windows), allow(dead_code))] // Windows-only at runtime, unit-tested everywhere
pub fn health_badge_rgb(status: &str) -> Option<[u8; 3]> {
    match status {
        "optimal" => Some([0x34, 0xd3, 0x99]),
        "degraded" => Some([0xfb, 0xbf, 0x24]),
        "critical" => Some([0xf4, 0x3f, 0x5e]),
        _ => None,
    }
}

/// Paints a status dot with a dark separating ring into the bottom-right corner of an RGBA icon
/// (Windows has no menu bar text, so the icon itself must carry the health state).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn paint_health_badge(rgba: &[u8], width: u32, height: u32, rgb: [u8; 3]) -> Vec<u8> {
    let mut out = rgba.to_vec();
    let size = f64::from(width.min(height));
    let radius = size * 0.22;
    let ring = radius + size * 0.06;
    let (cx, cy) = (f64::from(width) - ring, f64::from(height) - ring);
    for y in 0..height {
        for x in 0..width {
            let d = ((f64::from(x) + 0.5 - cx).powi(2) + (f64::from(y) + 0.5 - cy).powi(2)).sqrt();
            let px = ((y * width + x) * 4) as usize;
            if d <= radius {
                out[px..px + 4].copy_from_slice(&[rgb[0], rgb[1], rgb[2], 0xff]);
            } else if d <= ring {
                out[px..px + 4].copy_from_slice(&[0x10, 0x14, 0x1c, 0xff]);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{
        compute_popover_geometry, format_compact_bps, format_compact_rtt, should_show_hover,
        should_suppress_on_down, PopoverMode,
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
        assert_eq!(PopoverMode::Hover.as_str(), "hover");
        assert_eq!(PopoverMode::Hud.logical_size(), (408.0, 530.0));
        assert_eq!(PopoverMode::Menu.logical_size(), (344.0, 256.0));
        assert_eq!(PopoverMode::Hover.logical_size(), (344.0, 150.0));
        assert_eq!(PopoverMode::menu_logical_size(1, true), (344.0, 256.0));
        assert_eq!(PopoverMode::menu_logical_size(2, true), (344.0, 294.0));
        assert_eq!(PopoverMode::menu_logical_size(9, true), (344.0, 319.0));
        assert_eq!(PopoverMode::menu_logical_size(1, false), (344.0, 222.0));
    }

    #[test]
    fn computes_centered_and_edge_clamped_popover_geometry() {
        let (menu_w, menu_h) = PopoverMode::Menu.logical_size();
        // Centered tray icon on a 3024px-wide Retina display (scale 2.0 -> pop_w = 688, gap = 12)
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
        assert_eq!(centered.x, 1596);
        assert_eq!(centered.y, 60);
        assert_eq!(centered.placement.as_str(), "top");
        assert!((centered.anchor_x - 50.0).abs() < 0.01);

        // Near right edge: clamped within monitor width minus 8pt margin, anchor shifts right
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
        assert_eq!(right_edge.x, 2320);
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
                388.,
                488.,
                scale,
                Some((left, 0., width, height)),
            );
            assert_eq!(g.y, (height - 40. - 488. * scale - 6. * scale) as i32);
            assert_eq!(g.x, (left + 8. * scale) as i32);
            assert_eq!(g.anchor_x, 14.);
            assert_eq!(g.placement.as_str(), "bottom");
        }
    }

    #[test]
    fn hover_preview_yields_to_open_hud_or_menu_and_never_suppresses_click() {
        assert!(should_show_hover(false, PopoverMode::Hud, true));
        assert!(should_show_hover(true, PopoverMode::Hover, true));
        assert!(!should_show_hover(true, PopoverMode::Hud, true));
        assert!(!should_show_hover(true, PopoverMode::Menu, true));
        assert!(!should_show_hover(false, PopoverMode::Hover, false));
        // Clicking while Hover preview is open must never suppress opening Hud or Menu
        assert!(!should_suppress_on_down(true, false, PopoverMode::Hover, PopoverMode::Hud));
        assert!(!should_suppress_on_down(true, false, PopoverMode::Hover, PopoverMode::Menu));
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

    #[test]
    fn health_badge_paints_only_the_corner() {
        let (w, h) = (16u32, 16u32);
        let base = vec![0u8; (w * h * 4) as usize];
        let out = super::paint_health_badge(&base, w, h, [1, 2, 3]);
        let px = |x: u32, y: u32| &out[((y * w + x) * 4) as usize..((y * w + x) * 4 + 4) as usize];
        assert_eq!(px(0, 0), [0, 0, 0, 0]);
        assert_eq!(px(12, 12), [1, 2, 3, 255]);
        assert_eq!(super::health_badge_rgb("demo"), None);
        assert!(super::health_badge_rgb("critical").is_some());
    }

    #[test]
    fn pick_monitor_matches_containment_and_nearest_edge() {
        let monitors = [
            super::MonitorRect {
                x: 0.0,
                y: 0.0,
                width: 3024.0,
                height: 1964.0,
                work_x: 0.0,
                work_y: 0.0,
                work_w: 3024.0,
                work_h: 1964.0,
                scale: 2.0,
            },
            super::MonitorRect {
                x: 3024.0,
                y: 0.0,
                width: 3840.0,
                height: 2160.0,
                work_x: 3024.0,
                work_y: 0.0,
                work_w: 3840.0,
                work_h: 2160.0,
                scale: 2.0,
            },
        ];
        assert_eq!(super::pick_monitor_for_point(&monitors, 2500.0, 20.0), Some(0));
        assert_eq!(super::pick_monitor_for_point(&monitors, 4200.0, 12.0), Some(1));
        assert_eq!(super::pick_monitor_for_point(&monitors, 4200.0, -4.0), Some(1));
        assert_eq!(super::pick_monitor_for_point(&[], 10.0, 10.0), None);
    }

    #[test]
    fn resolve_tray_anchor_rejects_stale_rects_and_falls_back_to_click() {
        let mon = super::MonitorRect {
            x: 0.0,
            y: 0.0,
            width: 3024.0,
            height: 1964.0,
            work_x: 0.0,
            work_y: 0.0,
            work_w: 3024.0,
            work_h: 1964.0,
            scale: 2.0,
        };
        let live = (2400.0, 0.0, 120.0, 48.0);
        let event = (2390.0, 0.0, 120.0, 48.0);
        assert_eq!(
            super::resolve_tray_anchor(Some(live), Some(event), (2450.0, 20.0), Some(&mon)),
            live
        );
        // Stale live rect at (0, 0) far from click falls back to valid event rect
        assert_eq!(
            super::resolve_tray_anchor(
                Some((0.0, 0.0, 20.0, 20.0)),
                Some(event),
                (2450.0, 20.0),
                Some(&mon),
            ),
            event
        );
        // Both rects stale/missing -> synthesize clean anchor around click_pos
        let fallback = super::resolve_tray_anchor(
            Some((0.0, 0.0, 0.0, 0.0)),
            Some((200.0, 0.0, 40.0, 48.0)),
            (2450.0, 20.0),
            Some(&mon),
        );
        assert_eq!(fallback, (2450.0 - 28.0, 0.0, 56.0, 48.0));

        // Rect shifted 120pt rightward from click (previously accepted by 240pt tolerance) is rejected
        let shifted = super::resolve_tray_anchor(
            Some((1880.0, 0.0, 168.0, 66.0)),
            Some((1880.0, 0.0, 168.0, 66.0)),
            (1640.0, 20.0),
            Some(&mon),
        );
        assert_eq!(shifted, (1640.0 - 28.0, 0.0, 56.0, 48.0));
    }
}
