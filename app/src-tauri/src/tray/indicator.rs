use super::update_tray_title_values;
use crate::models::{AppSettings, TelemetrySnapshot};
#[cfg(any(windows, test))]
use crate::models::LocalShieldStatus;
use tauri::AppHandle;

pub fn local_delay(snapshot: &TelemetrySnapshot) -> Option<u32> {
    let shield = &snapshot.local_shield;
    let live = snapshot.subscription.as_ref()?;
    if !shield.mihomo_connected || !live.mihomo_connected || shield.mode.eq_ignore_ascii_case("direct") {
        return None;
    }
    live.delay_ms
}

pub fn update_tray_title(app: &AppHandle, snapshot: &TelemetrySnapshot, settings: &AppSettings) {
    let shield = &snapshot.local_shield;
    let down = shield.mihomo_connected.then_some(shield.local_down_bps);
    let delay = local_delay(snapshot);
    update_tray_title_values(app, down, delay, &settings.tray_display);
    #[cfg(windows)]
    update_tray_health_icon(app, badge_status(shield, delay));
}

#[cfg(any(windows, test))]
fn badge_status(shield: &LocalShieldStatus, delay: Option<u32>) -> &'static str {
    if !shield.mihomo_connected {
        "idle"
    } else if shield.mode.eq_ignore_ascii_case("direct") {
        "degraded"
    } else if shield.ipv6_leak == Some(true) {
        "critical"
    } else {
        match delay {
            None => "idle",
            Some(0 | 501..) => "critical",
            Some(401..=500) => "degraded",
            Some(251..=400) => "fair",
            Some(_) => "optimal",
        }
    }
}

#[cfg(windows)]
fn update_tray_health_icon(app: &AppHandle, status: &str) {
    use super::{health_badge_rgb, paint_health_badge};
    use std::sync::{Mutex, OnceLock};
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_badge_does_not_inherit_host_health_or_assume_missing_samples_are_healthy() {
        let mut shield = LocalShieldStatus::default();
        assert_eq!(badge_status(&shield, Some(12)), "idle");
        shield.mihomo_connected = true;
        assert_eq!(badge_status(&shield, None), "idle");
        assert_eq!(badge_status(&shield, Some(0)), "critical");
        assert_eq!(badge_status(&shield, Some(50)), "optimal");
        assert_eq!(badge_status(&shield, Some(251)), "fair");
        assert_eq!(badge_status(&shield, Some(400)), "fair");
        assert_eq!(badge_status(&shield, Some(401)), "degraded");
        assert_eq!(badge_status(&shield, Some(500)), "degraded");
        assert_eq!(badge_status(&shield, Some(501)), "critical");
        shield.ipv6_leak = Some(true);
        assert_eq!(badge_status(&shield, Some(12)), "critical");
        shield.mode = "direct".into();
        assert_eq!(badge_status(&shield, Some(12)), "degraded");
    }
}
