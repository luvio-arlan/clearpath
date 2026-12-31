use super::StoredSubscriptionMeta;

const DEFAULT_REFRESH_HOURS: i64 = 24;

pub(super) fn is_refresh_due(meta: &StoredSubscriptionMeta, now: time::OffsetDateTime) -> bool {
    if meta.url.as_deref().is_none_or(|u| u.trim().is_empty()) {
        return false;
    }
    let hours = meta.update_interval_hours.map_or(DEFAULT_REFRESH_HOURS, i64::from);
    crate::clock::parse(&meta.updated_at)
        .is_none_or(|t| t > now || now - t >= time::Duration::hours(hours))
}

/// 只探测正在使用、且曾上报过用量的远程订阅，避免对其它订阅源高频请求。
pub(super) fn wants_usage_probe(meta: &StoredSubscriptionMeta, active_profile: Option<&str>) -> bool {
    active_profile == Some(meta.id.as_str())
        && meta.user_info.is_some()
        && meta.url.as_deref().is_some_and(|u| !u.trim().is_empty())
}

pub(super) fn record_activation_result(
    meta: &mut StoredSubscriptionMeta,
    result: &Result<bool, String>,
) -> Option<String> {
    if result.is_ok() {
        return None;
    }
    let warning = "订阅已更新，但新配置未能应用。请检查配置后重新启用。".to_string();
    meta.last_error = Some(warning.clone());
    Some(warning)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta(url: Option<&str>, updated_at: &str, hours: Option<u32>) -> StoredSubscriptionMeta {
        StoredSubscriptionMeta {
            id: "p".into(),
            name: "p".into(),
            source_type: "url".into(),
            url: url.map(str::to_string),
            format: "clash".into(),
            node_count: 0,
            rule_count: 0,
            group_count: 0,
            user_info: None,
            quota_override: None,
            updated_at: updated_at.into(),
            update_interval_hours: hours,
            last_error: None,
        }
    }

    #[test]
    fn refresh_due_follows_interval_and_skips_local_profiles() {
        let now = crate::clock::parse("2026-12-09T12:00:00Z").unwrap();
        let url = Some("https://sub.example.com/s");
        assert!(!is_refresh_due(&meta(None, "2020-01-01T00:00:00Z", None), now));
        assert!(!is_refresh_due(&meta(url, "2026-12-09T00:00:00Z", None), now));
        assert!(is_refresh_due(&meta(url, "2026-12-08T11:00:00Z", None), now));
        assert!(is_refresh_due(&meta(url, "2026-12-09T05:00:00Z", Some(6)), now));
        assert!(is_refresh_due(&meta(url, "garbage", None), now));
        assert!(is_refresh_due(&meta(url, "2027-01-01T00:00:00Z", None), now));
    }

    #[test]
    fn usage_probe_only_targets_the_active_remote_profile_with_usage() {
        let url = Some("https://sub.example.com/s");
        let mut entry = meta(url, "2026-12-09T00:00:00Z", None);
        assert!(!wants_usage_probe(&entry, Some("p")));
        entry.user_info = Some(Default::default());
        assert!(wants_usage_probe(&entry, Some("p")));
        assert!(!wants_usage_probe(&entry, Some("other")));
        assert!(!wants_usage_probe(&entry, None));
        entry.url = None;
        assert!(!wants_usage_probe(&entry, Some("p")));
    }

    #[test]
    fn refresh_distinguishes_saved_content_from_running_config() {
        let mut entry = meta(None, "", None);
        assert!(record_activation_result(&mut entry, &Ok(false)).is_none());
        assert!(record_activation_result(&mut entry, &Ok(true)).is_none());
        assert!(entry.last_error.is_none());
        let warning = record_activation_result(&mut entry, &Err("private detail".into())).unwrap();
        assert!(warning.contains("未能应用"));
        assert!(!warning.contains("private"));
        assert_eq!(entry.last_error, Some(warning));
    }
}
