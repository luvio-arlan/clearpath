use super::*;

const RAW: &str = "proxies:\n  - {name: Sample, type: http, server: demo.invalid, port: 8080}\n# synthetic-marker\n";

fn sample(id: &str) -> StoredSubscriptionMeta {
    serde_json::from_value(serde_json::json!({
        "id":id, "name":"demo", "sourceType":"manual", "format":"clash",
        "nodeCount":1, "updatedAt":"2026-12-10T00:00:00Z"
    }))
    .unwrap()
}

#[test]
fn subscription_cache_tracks_external_edits_and_corrupt_data_is_preserved_on_retry() {
    isolated_storage(|| {
        upsert_subscription_record(sample("one"), RAW).unwrap();
        assert_eq!(load_subscriptions_meta()[0].name, "demo");
        let path = subscriptions_file();
        let mut edited = sample("one");
        edited.name = "edit".into();
        write_atomic_file(&path, &serde_json::to_vec_pretty(&[edited]).unwrap(), true).unwrap();
        assert_eq!(load_subscriptions_meta()[0].name, "edit");
        fs::write(&path, b"{").unwrap();
        for _ in 0..2 {
            assert!(try_load_subscriptions_meta().is_err());
            assert!(upsert_subscription_record(sample("two"), RAW).is_err());
            assert_eq!(fs::read(&path).unwrap(), b"{");
            assert!(!profile_raw_path("two").unwrap().exists());
        }
        write_atomic_file(&path, &serde_json::to_vec(&[sample("one")]).unwrap(), true).unwrap();
        assert_eq!(load_subscriptions_meta()[0].name, "demo");
    });
}

#[test]
fn stale_selection_cannot_import_from_a_replaced_profile() {
    isolated_storage(|| {
        let mut meta = sample("one");
        let original = meta.updated_at.clone();
        upsert_subscription_record(meta.clone(), RAW).unwrap();
        let (same, raw) = load_profile_revision("one", &original).unwrap();
        assert_eq!(same.id, "one");
        assert_eq!(raw, RAW);
        meta.updated_at = "2026-12-10T00:01:00Z".into();
        upsert_subscription_record(meta.clone(), "changed").unwrap();
        assert!(load_profile_revision("one", &original).is_err());
        assert_eq!(load_profile_revision("one", &meta.updated_at).unwrap().1, "changed");
        remove_subscription_record("one").unwrap();
        assert!(load_profile_revision("one", &meta.updated_at).is_err());
    });
}

#[test]
fn subscription_removal_is_all_or_nothing_and_ids_cannot_alias_on_macos() {
    isolated_storage(|| {
        upsert_subscription_record(sample("one"), RAW).unwrap();
        assert!(upsert_subscription_record(sample("ONE"), "other").is_err());
        assert!(remove_subscription_record("ONE").is_err());
        assert_eq!(load_profile_raw("one").unwrap(), RAW);
        let raw = profile_raw_path("one").unwrap();
        fs::remove_file(&raw).unwrap();
        fs::create_dir(&raw).unwrap();
        assert!(remove_subscription_record("one").is_err());
        assert_eq!(load_subscriptions_meta().len(), 1);
        fs::remove_dir(&raw).unwrap();
        assert!(remove_subscription_record("one").unwrap().is_empty());
        assert!(build_bundle().unwrap().profiles.is_empty());
    });
}

#[test]
fn checked_save_leaves_invalid_custom_config_in_place() {
    isolated_storage(|| {
        let base = load_custom_config();
        ensure_dirs().unwrap();
        let path = custom_config_file();
        fs::write(&path, b"{").unwrap();
        assert!(save_custom_config_checked(&base, &base).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"{");
    });
}

#[test]
fn webdav_credentials_and_completion_are_bound_to_the_original_target() {
    isolated_storage(|| {
        let first = "https://first.invalid/dav";
        let second = "https://second.invalid/dav";
        assert!(save_webdav(first, "alice", None).is_err());
        save_webdav(first, "alice", Some("test")).unwrap();
        let initial = load_webdav();
        mark_backup_done("now", &initial).unwrap();
        let saved = save_webdav(&format!("{first}/"), "alice", None).unwrap();
        assert_eq!(saved.last_backup_at.as_deref(), Some("now"));
        assert!(saved.password_set);
        assert!(save_webdav(second, "alice", Some("")).is_err());
        assert!(save_webdav(first, "bob", None).is_err());
        assert_eq!(saved, webdav_status());
        let old = load_webdav();
        let changed = save_webdav(second, "alice", Some("replacement")).unwrap();
        assert_eq!(changed.last_backup_at, None);
        assert!(mark_backup_done("later", &old).is_err());
        assert_eq!(webdav_status(), changed);
    });
}

#[test]
fn strict_backup_ignores_cache_and_never_moves_corrupt_local_data() {
    isolated_storage(|| {
        assert!(build_bundle().unwrap().subscriptions.is_empty());
        for path in [subscriptions_file(), custom_config_file(), nodes_file()] {
            ensure_dirs().unwrap();
            fs::write(&path, b"{").unwrap();
            assert!(build_bundle().is_err());
            assert_eq!(fs::read(&path).unwrap(), b"{");
            fs::remove_file(path).unwrap();
        }
        upsert_subscription_record(sample("one"), RAW).unwrap();
        let bundle = build_bundle().unwrap();
        let bytes = serde_json::to_vec(&bundle).unwrap();
        let back: BackupBundle = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(back.profiles["one"], RAW);
        assert_eq!(back.version, BUNDLE_VERSION);
        let json = String::from_utf8(bytes).unwrap();
        assert!(!json.contains("password"));
        let duplicate = json.replace("\"profiles\":{", "\"profiles\":{\"one\":\"other\",");
        assert!(serde_json::from_str::<BackupBundle>(&duplicate).is_err());
        fs::remove_file(subscriptions_file()).unwrap();
        assert!(build_bundle().is_err());
        upsert_subscription_record(sample("one"), RAW).unwrap();
        fs::remove_file(profile_raw_path("one").unwrap()).unwrap();
        assert!(build_bundle().is_err());
    });
}

#[test]
fn invalid_bundle_never_overwrites_an_earlier_profile() {
    isolated_storage(|| {
        upsert_subscription_record(sample("one"), RAW).unwrap();
        let mut bundle = build_bundle().unwrap();
        bundle
            .profiles
            .insert("one".into(), RAW.replace("Sample", "Altered"));
        let reject = |mut candidate: BackupBundle, edit: fn(&mut BackupBundle)| {
            edit(&mut candidate);
            assert!(restore_bundle(candidate).is_err());
            assert_eq!(load_profile_raw("one").unwrap(), RAW);
        };
        reject(bundle.clone(), |b| b.version += 1);
        reject(bundle.clone(), |b| b.created_at = "2026-02-30T00:00:00Z".into());
        reject(bundle.clone(), |b| b.profiles.clear());
        reject(bundle.clone(), |b| b.subscriptions.push(sample("one")));
        reject(bundle.clone(), |b| {
            b.subscriptions.push(sample("ONE"));
            b.profiles.insert("ONE".into(), RAW.into());
        });
        reject(bundle.clone(), |b| {
            b.custom_config.custom_rules.push("broken".into())
        });
        reject(bundle.clone(), |b| {
            b.custom_config.extra_yaml = "bad: [".into()
        });
        reject(bundle.clone(), |b| {
            b.nodes.push(
                serde_json::from_value(serde_json::json!({"id":"test","host":"invalid host"}))
                    .unwrap(),
            );
        });
        reject(bundle.clone(), |b| {
            b.subscriptions.push(sample("two"));
            b.profiles.insert("two".into(), "broken".into());
        });
        reject(bundle, |b| {
            b.profiles
                .insert("one".into(), "a".repeat(MAX_SUB_BODY_BYTES + 1));
        });
    });
}

#[test]
fn restore_merges_nodes_keeps_other_subscriptions_and_refreshes_cache() {
    isolated_storage(|| {
        upsert_subscription_record(sample("one"), RAW).unwrap();
        let mut bundle = build_bundle().unwrap();
        bundle.custom_config.tun_enable = false;
        bundle.nodes = serde_json::from_value(serde_json::json!([
            {"id":"existing", "host":"remote.invalid"},
            {"id":"added", "host":"added.invalid"}
        ]))
        .unwrap();
        let local: Vec<NodeConfig> = serde_json::from_value(serde_json::json!([
            {"id":"existing", "host":"local.invalid"}
        ]))
        .unwrap();
        save_nodes(&local).unwrap();
        upsert_subscription_record(sample("two"), RAW).unwrap();
        remove_subscription_record("one").unwrap();
        assert_eq!(load_subscriptions_meta().len(), 1);
        let summary = restore_bundle(bundle).unwrap();
        assert_eq!(
            (
                summary.nodes_added,
                summary.nodes_skipped,
                summary.subscriptions
            ),
            (1, 1, 1)
        );
        assert_eq!(load_subscriptions_meta().len(), 2);
        assert_eq!(load_profile_raw("one").unwrap(), RAW);
        assert_eq!(load_nodes()[0].host, "local.invalid");
        assert!(!load_custom_config().tun_enable);
        assert_eq!(build_bundle().unwrap().nodes.len(), 2);
    });
}

#[test]
fn checked_save_rejects_stale_draft_without_overwriting_the_newer_edit() {
    isolated_storage(|| {
        let base = load_custom_config();
        let mut changed = base.clone();
        changed.tun_enable = false;
        save_custom_config_checked(&changed, &base).unwrap();
        let mut stale = base.clone();
        stale.mixed_port += 1;
        assert!(save_custom_config_checked(&stale, &base).is_err());
        assert_eq!(load_custom_config(), changed);
    });
}

#[test]
fn custom_config_cache_refreshes_after_external_or_checked_writes() {
    isolated_storage(|| {
        ensure_dirs().unwrap();
        let base = load_custom_config();
        assert!(base.block_quic);
        let mut external = base.clone();
        external.block_quic = false;
        let json = serde_json::to_vec(&external).unwrap();
        write_atomic_file(&custom_config_file(), &json, true).unwrap();
        assert!(!load_custom_config().block_quic, "external write must invalidate cache");

        let before = load_custom_config();
        let mut changed = before.clone();
        changed.cn_direct = !before.cn_direct;
        save_custom_config_checked(&changed, &before).unwrap();
        assert_eq!(load_custom_config().cn_direct, changed.cn_direct, "checked save must be visible immediately");
    });
}

#[test]
fn refresh_uses_latest_local_calibration_and_only_resets_it_on_a_new_cycle() {
    use crate::subscription::models::{SubscriptionQuotaOverride, SubscriptionUserInfo};
    isolated_storage(|| {
        let mut prev = sample("one");
        prev.user_info = Some(SubscriptionUserInfo {
            download: 10,
            ..Default::default()
        });
        upsert_subscription_record(prev.clone(), RAW).unwrap();
        let latest = update_subscription_quota("one", |m| {
            m.quota_override = Some(SubscriptionQuotaOverride {
                multiplier: 2,
                calibrated_raw_baseline: Some(10),
                calibrated_used_bytes: Some(20),
                ..Default::default()
            });
        })
        .unwrap();
        let mut next = prev.clone();
        next.updated_at = "second".into();
        next.user_info = None;
        let stored = store_refresh(&prev, next, RAW).unwrap();
        assert_eq!(stored.user_info, prev.user_info);
        assert_eq!(stored.quota_override, latest.quota_override);
        assert_eq!(
            load_subscriptions_meta()[0].quota_override,
            latest.quota_override
        );
        let mut reset = stored.clone();
        reset.user_info = Some(SubscriptionUserInfo::default());
        let quota = store_refresh(&stored, reset, RAW)
            .unwrap()
            .quota_override
            .unwrap();
        assert_eq!(quota.multiplier, 2);
        assert_eq!(quota.calibrated_used_bytes, None);
        assert_eq!(quota.calibrated_raw_baseline, None);
    });
}

#[test]
fn custom_config_replacement_and_corruption_are_not_cache_hits() {
    isolated_storage(|| {
        ensure_dirs().unwrap();
        let path = custom_config_file();
        let mut cfg = CustomConfig::default();
        let write = |cfg: &CustomConfig| write_atomic_file(&path, &serde_json::to_vec(cfg).unwrap(), true).unwrap();
        write(&cfg);
        let timestamp = fs::metadata(&path).unwrap().modified().unwrap();
        let original = try_load_custom_config().unwrap();
        cfg.mixed_port += 1;
        write(&cfg);
        fs::File::options().write(true).open(&path).unwrap().set_modified(timestamp).unwrap();
        assert_ne!(try_load_custom_config().unwrap().mixed_port, original.mixed_port);
        fs::write(&path, b"{").unwrap();
        assert!(try_load_custom_config().is_err());
        assert_eq!(fs::read(&path).unwrap(), b"{");
        write(&cfg);
        assert_eq!(try_load_custom_config().unwrap().mixed_port, cfg.mixed_port);
    });
}

#[test]
fn legacy_subscriptions_can_be_backed_up_and_restored_without_loosening_count_checks() {
    isolated_storage(|| {
        let mut meta = sample("old");
        meta.format = "surge".into();
        meta.node_count = 2000;
        let raw = format!("[Proxy]\n{}", "Test = http, demo.invalid, 8080\n".repeat(2200));
        upsert_subscription_record(meta, &raw).unwrap();
        let bundle = build_bundle().unwrap();
        remove_subscription_record("old").unwrap();
        let mut wrong = bundle.clone();
        wrong.subscriptions[0].node_count = 1999;
        assert!(restore_bundle(wrong).is_err());
        assert!(load_profile_raw("old").is_err());
        restore_bundle(bundle).unwrap();
        assert_eq!(load_profile_raw("old").unwrap(), raw);
        let all = crate::subscription::parser::parse_saved_profile(&raw).unwrap();
        assert_eq!(all.proxies.len(), 2200);
    });
}

#[test]
fn saving_over_limit_settings_never_writes_a_partial_configuration() {
    isolated_storage(|| {
        let original = CustomConfig::default();
        save_custom_config(&original).unwrap();
        let before = fs::read(custom_config_file()).unwrap();
        let mut oversized = original.clone();
        oversized.extra_yaml = "#".repeat(32 * 1024 + 1);
        assert!(save_custom_config_checked(&oversized, &original).is_err());
        assert_eq!(fs::read(custom_config_file()).unwrap(), before);
        write_atomic_file(&custom_config_file(), &serde_json::to_vec(&oversized).unwrap(), true).unwrap();
        assert!(try_load_custom_config().is_err());
        assert!(save_custom_config_checked(&original, &original).is_err());
    });
}
