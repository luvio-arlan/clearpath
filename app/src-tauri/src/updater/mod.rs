use crate::models::GitHubReleaseInfo;
use crate::state::{self, CockpitState};
use semver::Version;
use serde_json::Value;
use std::env::consts::{ARCH, OS};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;

const REPO_RELEASES_APIS: [&str; 2] = [
    "https://api.github.com/repos/luvio-arlan/clearpath/releases/latest",
    "https://api.github.com/repos/luvio-arlan/native-isp-vps/releases/latest",
];
const REPO_RELEASES_PAGE: &str = "https://github.com/luvio-arlan/clearpath/releases";
const REPO_MANIFEST_URLS: [&str; 2] = [
    "https://github.com/luvio-arlan/clearpath/releases/latest/download/latest.json",
    "https://github.com/luvio-arlan/native-isp-vps/releases/latest/download/latest.json",
];
static LAST_SUCCESS_SECS: AtomicI64 = AtomicI64::new(0);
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
        download_size: None,
    }
}

fn target_platform_keys(os: &str, arch: &str) -> &'static [&'static str] {
    match (os, arch) {
        ("macos", "aarch64") => &["darwin-aarch64", "darwin-aarch64-app"],
        _ => &[],
    }
}

fn target_sig_suffix(os: &str, arch: &str) -> Option<&'static str> {
    match (os, arch) {
        ("macos", "aarch64") => Some("_aarch64.app.tar.gz.sig"),
        _ => None,
    }
}

fn version_info(current: &str, version: &Value) -> GitHubReleaseInfo {
    let mut info = default_release_info(current);
    let tag = version
        .as_str()
        .unwrap_or("")
        .trim()
        .trim_start_matches(['v', 'V']);
    if let Ok(latest) = Version::parse(tag) {
        if latest.pre.is_empty() {
            info.has_update = Version::parse(current).is_ok_and(|installed| latest > installed);
            info.latest_version = Some(tag.to_string());
        }
    }
    info
}

fn parse_release_info_for(current: &str, json: &Value, os: &str, arch: &str) -> GitHubReleaseInfo {
    if json.get("draft").and_then(Value::as_bool) == Some(true)
        || json.get("prerelease").and_then(Value::as_bool) == Some(true)
    {
        return default_release_info(current);
    }

    if target_platform_keys(os, arch).is_empty() {
        return default_release_info(current);
    }
    let mut info = version_info(current, &json["tag_name"]);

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
        let uploaded = || assets.iter().filter(|asset| {
            asset["size"].as_u64().is_some_and(|size| size > 0)
                && asset.get("state").is_none_or(|state| state == "uploaded")
        });
        let names = || uploaded().filter_map(|asset| asset["name"].as_str());
        info.download_size = target_sig_suffix(os, arch).and_then(|sig| {
            let suffix = sig.trim_end_matches(".sig");
            uploaded().find_map(|asset| {
                let name = asset["name"].as_str()?;
                let size = asset["size"].as_u64()?;
                if !name.to_ascii_lowercase().ends_with(suffix) {
                    return None;
                }
                let signature = format!("{name}.sig");
                names()
                    .any(|file| file.eq_ignore_ascii_case(&signature))
                    .then_some(size)
            })
        });
        info.updater_ready =
            info.download_size.is_some() && names().any(|name| name == "latest.json");
    }

    info
}

fn parse_manifest_info_for(current: &str, json: &Value, os: &str, arch: &str) -> GitHubReleaseInfo {
    if target_platform_keys(os, arch).is_empty() {
        return default_release_info(current);
    }
    let mut info = version_info(current, &json["version"]);
    if let Some(version) = &info.latest_version {
        info.release_url = format!("{REPO_RELEASES_PAGE}/tag/v{version}");
    }
    info.release_notes = json["notes"].as_str().map(str::to_string);
    info.published_at = json["pub_date"].as_str().map(str::to_string);
    info.updater_ready = target_platform_keys(os, arch).iter().any(|&key| {
        let platform = &json["platforms"][key];
        platform["signature"]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty())
            && platform["url"].as_str().is_some_and(|url| {
                url.starts_with("https://") && reqwest::Url::parse(url).is_ok_and(|u| u.has_host())
            })
    });
    info
}

fn should_run_periodic_check(enabled: bool, last_checked_secs: i64, now_secs: i64) -> bool {
    enabled
        && (last_checked_secs == 0
            || now_secs < last_checked_secs
            || now_secs.saturating_sub(last_checked_secs) >= PERIODIC_CHECK_INTERVAL_SECS)
}

pub async fn check_github_release() -> GitHubReleaseInfo {
    let current = env!("CARGO_PKG_VERSION");
    let Ok(client) = crate::platform::http::client_builder()
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(10))
        .user_agent(format!("clearpath/{current}"))
        .build()
    else {
        return default_release_info(current);
    };

    for (url, manifest) in REPO_RELEASES_APIS
        .map(|url| (url, false))
        .into_iter()
        .chain(REPO_MANIFEST_URLS.map(|url| (url, true)))
    {
        let mut req = client.get(url).header("Cache-Control", "no-cache");
        if !manifest {
            req = req.header("Accept", "application/vnd.github+json");
        }
        let Ok(resp) = req.send().await else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        let Ok(body) = crate::local_probe::bounded_body(resp, 512 * 1024).await else {
            continue;
        };
        if let Ok(parsed) = serde_json::from_slice(&body) {
            let info = if manifest {
                parse_manifest_info_for(current, &parsed, OS, ARCH)
            } else {
                parse_release_info_for(current, &parsed, OS, ARCH)
            };
            if info.latest_version.is_some() {
                LAST_SUCCESS_SECS.store(
                    time::OffsetDateTime::now_utc().unix_timestamp(),
                    Ordering::Relaxed,
                );
                return info;
            }
        }
    }

    default_release_info(current)
}

pub fn spawn_periodic_check(app: AppHandle, state: Arc<CockpitState>) {
    tauri::async_runtime::spawn(async move {
        let mut delay_secs = 45;
        let mut last_notified_version: Option<String> = None;

        loop {
            tokio::time::sleep(Duration::from_secs(delay_secs)).await;
            delay_secs = PERIODIC_WAKE_TICK_SECS;
            let enabled = state.settings.read().await.auto_check_updates;
            let now_secs = time::OffsetDateTime::now_utc().unix_timestamp();
            if !should_run_periodic_check(
                enabled,
                LAST_SUCCESS_SECS.load(Ordering::Relaxed),
                now_secs,
            ) {
                continue;
            }
            let info = check_github_release().await;
            if !info.has_update {
                continue;
            }
            let _ = app.emit("cockpit://update-available", &info);
            if let Some(latest) = info.latest_version.as_deref() {
                let already_notified = last_notified_version.as_deref() == Some(latest);
                if info.updater_ready && !already_notified && !state::any_window_visible(&app) {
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
        let mut payload = json!({
            "tag_name": "v0.6.0",
            "html_url": "https://github.com/luvio-arlan/clearpath/releases/tag/v0.6.0",
            "body": "- 新增沉浸式更新页\n- 优化后台检查",
            "published_at": "2026-12-04T06:00:00Z",
            "draft": false,
            "prerelease": false,
            "assets": [
                { "name": "Clearpath_0.6.0_aarch64.app.tar.gz.SIG", "size": 428 },
                { "name": "latest.json", "size": 950 },
                { "name": "Clearpath_0.6.0_aarch64.app.tar.gz", "size": 13_841_203 },
                { "name": "Clearpath_0.6.0_aarch64.dmg", "size": 20_000_000 }
            ]
        });
        let info = parse_release_info_for("0.5.4", &payload, "macos", "aarch64");
        assert_eq!(info.download_size, Some(13_841_203));
        assert_eq!(
            parse_release_info_for("0.5.4", &payload, "windows", "x86_64").download_size,
            None
        );
        assert!(info.has_update);
        assert_eq!(info.latest_version.as_deref(), Some("0.6.0"));
        assert!(info.updater_ready);
        assert!(info
            .release_notes
            .as_deref()
            .unwrap_or("")
            .contains("沉浸式更新页"));

        let same = parse_release_info_for("0.6.0", &payload, "macos", "aarch64");
        assert!(same.updater_ready);
        assert_eq!(
            parse_release_info_for("0.6.0", &json!({"html_url":"file:///tmp/update"}), OS, ARCH)
                .release_url,
            REPO_RELEASES_PAGE
        );
        assert!(!same.has_update);
        assert_eq!(same.latest_version.as_deref(), Some("0.6.0"));
        for os in ["windows", "macos"] {
            let legacy = parse_release_info_for("0.5.4", &payload, os, "x86_64");
            assert!(!legacy.has_update && !legacy.updater_ready);
            assert!(
                !parse_manifest_info_for("0.5.4", &json!({"version":"0.6.0"}), os, "x86_64")
                    .has_update
            );
        }
        payload["assets"][1] = Value::Null;
        assert!(!parse_release_info_for("0.5.4", &payload, "macos", "aarch64").updater_ready);
    }

    #[test]
    fn incomplete_or_mismatched_bundles_do_not_offer_installation() {
        let mut payload = json!({
            "tag_name": "v1.0.1",
            "assets": [
                {"name":"latest.json","size":950},
                {"name":"Clearpath_aarch64.app.tar.gz.sig","size":428}
            ]
        });
        let parse = |p: &Value| parse_release_info_for("1.0.0", p, "macos", "aarch64");
        assert!(parse(&payload).has_update);
        assert!(!parse(&payload).updater_ready);
        payload["assets"]
            .as_array_mut()
            .unwrap()
            .push(json!({"name":"Other_aarch64.app.tar.gz","size":123}));
        assert!(!parse(&payload).updater_ready);
        payload["assets"][2] = json!({"name":"Clearpath_aarch64.app.tar.gz","size":0});
        assert!(!parse(&payload).updater_ready);
        payload["assets"][2]["size"] = json!(123);
        assert!(parse(&payload).updater_ready);
        assert_eq!(parse(&payload).download_size, Some(123));
        for index in 0..3 {
            for invalid in [json!({"size":0}), json!({"size":null}), json!({"state":"starter"})] {
                let mut partial = payload.clone();
                partial["assets"][index].as_object_mut().unwrap().extend(invalid.as_object().unwrap().clone());
                assert!(!parse(&partial).updater_ready, "incomplete asset {index}: {invalid}");
            }
        }
    }

    #[test]
    fn manifest_matches_only_signed_https_packages_for_this_target() {
        for (os, arch, key) in [
            ("macos", "aarch64", "darwin-aarch64"),
            ("macos", "aarch64", "darwin-aarch64-app"),
        ] {
            let mut manifest = json!({"version":"1.10.0", "notes":"Changes", "pub_date":"2026-12-07T00:00:00Z",
                "platforms":{(key):{"url":"https://example.org/package", "signature":"signed"}}});
            let parse = |current, json: &Value| parse_manifest_info_for(current, json, os, arch);
            let info = parse("1.9.0", &manifest);
            assert!(info.has_update && info.updater_ready);
            assert_eq!(
                info.release_url,
                format!("{REPO_RELEASES_PAGE}/tag/v1.10.0")
            );
            assert_eq!(info.release_notes.as_deref(), Some("Changes"));
            assert_eq!(info.published_at.as_deref(), Some("2026-12-07T00:00:00Z"));
            assert!(!parse("1.10.0", &manifest).has_update);
            assert!(!parse("2.0.0", &manifest).has_update);
            manifest["version"] = json!("1.10.0-rc.1");
            assert!(!parse("1.9.0", &manifest).has_update);
            manifest["version"] = json!("1.10.0");
            manifest["platforms"][key]["signature"] = json!(" ");
            assert!(!parse("1.0.0", &manifest).updater_ready);
            manifest["platforms"][key]["signature"] = json!("signed");
            for url in ["", "https://", "http://example.org/package"] {
                manifest["platforms"][key]["url"] = json!(url);
                assert!(!parse("1.0.0", &manifest).updater_ready);
            }
            manifest["platforms"] = json!({});
            assert!(!parse("1.0.0", &manifest).updater_ready);
        }
    }

    #[test]
    fn ignores_draft_and_prerelease_payloads() {
        let pre = json!({
            "tag_name": "v0.9.0-rc.1",
            "prerelease": true,
            "assets": [{ "name": "latest.json" }]
        });
        let info = parse_release_info_for("0.5.4", &pre, OS, ARCH);
        assert!(!info.has_update);
        assert!(info.latest_version.is_none());
        assert!(!info.updater_ready);
    }

    #[test]
    fn periodic_check_respects_toggle_and_six_hour_interval() {
        let base = 1_700_000_000_i64;
        assert!(should_run_periodic_check(true, 0, 45));
        assert!(should_run_periodic_check(true, base, base - 1));
        assert!(!should_run_periodic_check(false, 0, 45));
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
