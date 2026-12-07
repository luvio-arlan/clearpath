use crate::models::GitHubReleaseInfo;
use crate::state::{self, CockpitState};
use chrono::Utc;
use reqwest::Client;
use semver::Version;
use serde_json::Value;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;

const REPO_RELEASES_APIS: [&str; 2] = [
    "https://api.github.com/repos/luvio-arlan/clearpath/releases/latest",
    "https://api.github.com/repos/luvio-arlan/native-isp-vps/releases/latest",
];
const REPO_RELEASES_PAGE: &str = "https://github.com/luvio-arlan/clearpath/releases";
const PERIODIC_CHECK_INTERVAL_SECS: i64 = 6 * 60 * 60;
const PERIODIC_WAKE_TICK_SECS: u64 = 30 * 60;

fn default_release_info(current: &str) -> GitHubReleaseInfo {
    GitHubReleaseInfo {
        current_version: current.to_string(),
        latest_version: None,
        has_update: false,
        release_url: REPO_RELEASES_PAGE.to_string(),
        release_notes: None,
        published_at: None,
        updater_ready: false,
    }
}

fn parse_release_info(current: &str, json: &Value) -> GitHubReleaseInfo {
    let mut info = default_release_info(current);
    if json.get("draft").and_then(Value::as_bool) == Some(true)
        || json.get("prerelease").and_then(Value::as_bool) == Some(true)
    {
        return info;
    }

    let tag = json
        .get("tag_name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();

    if !tag.is_empty() {
        info.latest_version = Some(tag.clone());
        if let (Ok(cur_v), Ok(lat_v)) = (Version::parse(current), Version::parse(&tag)) {
            info.has_update = lat_v > cur_v;
        }
    }

    if let Some(url) = json.get("html_url").and_then(Value::as_str) {
        if url.starts_with("https://") {
            info.release_url = url.to_string();
        }
    }
    info.release_notes = json.get("body").and_then(Value::as_str).map(str::to_string);
    info.published_at = json
        .get("published_at")
        .and_then(Value::as_str)
        .map(str::to_string);

    if let Some(assets) = json.get("assets").and_then(Value::as_array) {
        info.updater_ready = assets.iter().any(|a| {
            a.get("name")
                .and_then(Value::as_str)
                .is_some_and(|n| n == "latest.json")
        });
    }

    info
}

fn should_run_periodic_check(enabled: bool, last_checked_secs: i64, now_secs: i64) -> bool {
    enabled && now_secs.saturating_sub(last_checked_secs) >= PERIODIC_CHECK_INTERVAL_SECS
}

pub async fn check_github_release() -> GitHubReleaseInfo {
    let current = env!("CARGO_PKG_VERSION");
    static CLIENT: OnceLock<Result<Client, reqwest::Error>> = OnceLock::new();
    let Ok(client) = CLIENT.get_or_init(|| {
        Client::builder()
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(8))
            .user_agent(format!("clearpath/{}", current))
            .build()
    }) else {
        return default_release_info(current);
    };

    for api_url in REPO_RELEASES_APIS {
        let Ok(resp) = client
            .get(api_url)
            .header("Accept", "application/vnd.github+json")
            .header("Cache-Control", "no-cache")
            .send()
            .await
        else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        let Ok(body) = crate::local_probe::bounded_body(resp, 512 * 1024).await else {
            continue;
        };
        if let Ok(parsed) = serde_json::from_slice(&body) {
            return parse_release_info(current, &parsed);
        }
    }

    default_release_info(current)
}

/// Periodic silent background check (every 6h wall-clock so sleep/wake doesn't miss checks).
/// Emits `cockpit://update-available` to WebViews and notifies once per version when collapsed.
pub fn spawn_periodic_check(app: AppHandle, state: Arc<CockpitState>) {
    tauri::async_runtime::spawn(async move {
        let mut last_checked_secs = Utc::now().timestamp();
        let mut last_notified_version: Option<String> = None;

        loop {
            tokio::time::sleep(Duration::from_secs(PERIODIC_WAKE_TICK_SECS)).await;
            let enabled = state.settings.read().await.auto_check_updates;
            let now_secs = Utc::now().timestamp();
            if !should_run_periodic_check(enabled, last_checked_secs, now_secs) {
                continue;
            }
            let info = check_github_release().await;
            if info.latest_version.is_some() {
                last_checked_secs = now_secs;
            }
            if !info.has_update {
                continue;
            }
            let _ = app.emit("cockpit://update-available", &info);
            if let Some(latest) = info.latest_version.as_deref() {
                let already_notified = last_notified_version.as_deref() == Some(latest);
                if !already_notified && !state::any_window_visible(&app) {
                    let _ = app
                        .notification()
                        .builder()
                        .title("Clearpath 发现新版本")
                        .body(format!("v{latest} 已发布，打开看板即可一键自动更新"))
                        .show();
                    last_notified_version = Some(latest.to_string());
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_release_and_detects_newer_version_and_updater_manifest() {
        let payload = json!({
            "tag_name": "v0.6.0",
            "html_url": "https://github.com/luvio-arlan/clearpath/releases/tag/v0.6.0",
            "body": "- 新增沉浸式更新页\n- 优化后台检查",
            "published_at": "2026-12-04T06:00:00Z",
            "draft": false,
            "prerelease": false,
            "assets": [
                { "name": "Clearpath_0.6.0_aarch64.dmg" },
                { "name": "latest.json" }
            ]
        });
        let info = parse_release_info("0.5.4", &payload);
        assert!(info.has_update);
        assert_eq!(info.latest_version.as_deref(), Some("0.6.0"));
        assert!(info.updater_ready);
        assert!(info
            .release_notes
            .as_deref()
            .unwrap_or("")
            .contains("沉浸式更新页"));

        let same = parse_release_info("0.6.0", &payload);
        assert_eq!(
            parse_release_info("0.6.0", &json!({"html_url":"file:///tmp/update"})).release_url,
            REPO_RELEASES_PAGE
        );
        assert!(!same.has_update);
        assert_eq!(same.latest_version.as_deref(), Some("0.6.0"));
    }

    #[test]
    fn ignores_draft_and_prerelease_payloads() {
        let pre = json!({
            "tag_name": "v0.9.0-rc.1",
            "prerelease": true,
            "assets": [{ "name": "latest.json" }]
        });
        let info = parse_release_info("0.5.4", &pre);
        assert!(!info.has_update);
        assert!(info.latest_version.is_none());
        assert!(!info.updater_ready);
    }

    #[test]
    fn periodic_check_respects_toggle_and_six_hour_interval() {
        let base = 1_700_000_000_i64;
        assert!(!should_run_periodic_check(
            false,
            base,
            base + PERIODIC_CHECK_INTERVAL_SECS
        ));
        assert!(!should_run_periodic_check(
            true,
            base,
            base + PERIODIC_CHECK_INTERVAL_SECS - 1
        ));
        assert!(should_run_periodic_check(
            true,
            base,
            base + PERIODIC_CHECK_INTERVAL_SECS
        ));
    }
}
