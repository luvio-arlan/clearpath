#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use native_isp_cockpit_lib::ip_care::intel::flag_to_country_code;
use native_isp_cockpit_lib::metrics::{downsample_buckets, HistoryStore};
use native_isp_cockpit_lib::models::{
    AppSettings, AppSettingsPatch, HistoryBucket, IncidentStatus, NodeConfig, NodeState,
    TelemetryPoint,
};
use native_isp_cockpit_lib::ssh::{build_ssh_args, SshMode};
use native_isp_cockpit_lib::stability::{StabilitySample, StabilityStore, HOUR_MS};
use native_isp_cockpit_lib::storage::{log::redact, SaveGate};
use native_isp_cockpit_lib::validate;
use std::sync::{Arc, Mutex};

fn sample_node(host: &str, user: &str, ssh_port: u16) -> NodeConfig {
    NodeConfig {
        id: "node-1".into(),
        name: "Test".into(),
        flag: "🇫🇷".into(),
        city: "Paris".into(),
        isp_tag: "ISP".into(),
        host: host.into(),
        vless_port: 443,
        panel_url: "http://127.0.0.1:2053".into(),
        panel_username: None,
        sub_url: None,
        mihomo_sub_url: None,
        ssh_port,
        ssh_user: user.into(),
        ssh_key_path: None,
        reality_target: None,
        monthly_total_gb: 1000.0,
        reset_day: 1,
        created_at: String::new(),
        source: "test".into(),
    }
}

#[test]
fn settings_normalize_clamps_corrupt_disk_values() {
    let mut settings = AppSettings {
        tray_display: "invalid-mode".into(),
        poll_active_secs: 0,
        poll_idle_secs: 9999,
        theme: "neon".into(),
        glass_transparency: 250,
        ..AppSettings::default()
    };
    settings.normalize();
    assert_eq!(settings.tray_display, "speed-rtt");
    assert_eq!(settings.poll_active_secs, 1);
    assert_eq!(settings.poll_idle_secs, 120);
    assert_eq!(settings.theme, "titanium");
    assert_eq!(settings.glass_transparency, 85);

    let patch = AppSettingsPatch {
        poll_active_secs: Some(99),
        poll_idle_secs: Some(1),
        theme: Some("obsidian".into()),
        glass_transparency: Some(120),
        ..Default::default()
    };
    patch.apply_to(&mut settings);
    assert_eq!(settings.poll_active_secs, 30);
    assert_eq!(settings.poll_idle_secs, 5);
    assert_eq!(settings.theme, "obsidian");
    assert_eq!(settings.glass_transparency, 85);
}

#[test]
fn ssh_builder_enforces_option_termination_and_valid_port() {
    let valid = sample_node("203.0.113.10", "ops", 2222);
    let args = build_ssh_args(&valid, SshMode::Dedicated, &[], "uptime", false).unwrap();
    let sep = args.iter().position(|a| a == "--").unwrap();
    assert_eq!(args[sep + 1], "ops@203.0.113.10");
    assert_eq!(args[sep + 2], "uptime");

    assert!(build_ssh_args(&sample_node("203.0.113.10", "ops", 0), SshMode::Dedicated, &[], "id", false).is_err());
    assert!(build_ssh_args(&sample_node("-oProxyCommand=id", "ops", 22), SshMode::Dedicated, &[], "id", false).is_err());
    assert!(validate::http_url("javascript:alert(1)", "panelUrl").is_err());
}

#[test]
fn save_gate_blocks_stale_concurrent_writers() {
    let gate = Arc::new(SaveGate::new());
    let log = Arc::new(Mutex::new(Vec::new()));
    let g1 = gate.bump();
    let g2 = gate.bump();
    let g3 = gate.bump();

    let handles: Vec<_> = [g1, g2, g3]
        .into_iter()
        .map(|gen| {
            let gate = Arc::clone(&gate);
            let log = Arc::clone(&log);
            std::thread::spawn(move || {
                gate.save_if_latest(gen, || {
                    log.lock().unwrap().push(gen);
                    Ok(())
                })
                .unwrap();
            })
        })
        .collect();
    for h in handles {
        h.join().unwrap();
    }
    assert_eq!(*log.lock().unwrap(), vec![g3]);
}

#[test]
fn redaction_and_flag_decoding_handle_edge_cases() {
    assert_eq!(
        redact("err 198.51.100.9:443 v6 2001:db8:: and 2001:db8::. end"),
        "err 198.x.x.x:443 v6 <ipv6> and <ipv6>. end"
    );
    assert_eq!(flag_to_country_code("🇫🇷").as_deref(), Some("FR"));
    assert_eq!(flag_to_country_code("🇨🇭").as_deref(), Some("CH"));
    assert_eq!(flag_to_country_code("🌐"), None);
}

#[test]
fn history_downsampling_handles_invalid_group_and_clamps_bounds() {
    let buckets = vec![HistoryBucket {
        ts: 60_000,
        avg_rtt_ms: Some(42.0),
        p95_rtt_ms: Some(50.0),
        rtt_method: Some("uplink-tcp".into()),
        loss_pct: 150.0,
        avg_local_down_bps: 1_000,
        avg_vps_down_bps: Some(2_000),
        xui_connected: Some(true),
        samples: 2,
        ..Default::default()
    }];
    assert!(downsample_buckets(&buckets, 0).is_empty());
    let grouped = downsample_buckets(&buckets, 600_000);
    assert_eq!(grouped.len(), 1);
    assert!(grouped[0].loss_pct <= 100.0);
    assert_eq!(grouped[0].avg_vps_down_bps, Some(2_000));
    assert_eq!(grouped[0].rtt_method.as_deref(), Some("uplink-tcp"));

    let mut store = HistoryStore::default();
    store.mark_rtt_epoch("n1", 1000);
    store.remove_node("n1");
    assert_eq!(store.rtt_epoch("n1"), i64::MIN);
}

#[test]
fn disconnected_panel_bucket_stays_none_and_preserves_rtt_method() {
    let mut store = HistoryStore::empty();
    store.record_real(
        "n1",
        TelemetryPoint {
            ts: 60_000,
            rtt_ms: Some(120.0),
            rtt_method: Some("http-head".into()),
            vps_down_bps: 0,
            xui_connected: Some(false),
            local_down_bps: 500,
            ..Default::default()
        },
    );
    store.record_real(
        "n1",
        TelemetryPoint {
            ts: 360_000,
            rtt_ms: Some(115.0),
            rtt_method: Some("uplink-tcp".into()),
            vps_down_bps: 0,
            xui_connected: Some(true),
            local_down_bps: 0,
            ..Default::default()
        },
    );
    let chart = store.get_24h_buckets("n1", 400_000);
    assert_eq!(chart.len(), 2);
    assert_eq!(chart[0].xui_connected, Some(false));
    assert_eq!(chart[0].avg_vps_down_bps, None);
    assert_eq!(chart[0].rtt_method.as_deref(), Some("http-head"));
    assert_eq!(chart[1].xui_connected, Some(true));
    assert_eq!(chart[1].avg_vps_down_bps, Some(0));
    assert_eq!(chart[1].rtt_method.as_deref(), Some("uplink-tcp"));

    let legacy: HistoryBucket = serde_json::from_str(
        r#"{"ts":60000,"avgRttMs":120.0,"p95RttMs":130.0,"lossPct":0.0,"avgLocalDownBps":10,"avgVpsDownBps":20,"samples":1}"#,
    )
    .unwrap();
    assert_eq!(legacy.avg_vps_down_bps, Some(20));
    assert_eq!(legacy.xui_connected, None);
}

#[test]
fn chart_window_excludes_stale_and_future_buckets() {
    let mut store = HistoryStore::empty();
    let day = 24 * 60 * 60 * 1000_i64;
    let base = 10 * day;
    store.record_real(
        "n1",
        TelemetryPoint {
            ts: base - day - 3_600_000,
            rtt_ms: Some(500.0),
            ..Default::default()
        },
    );
    for minute in 0..=10 {
        store.record_real(
            "n1",
            TelemetryPoint {
                ts: base + minute * 60_000,
                rtt_ms: Some(200.0),
                ..Default::default()
            },
        );
    }
    let chart = store.get_24h_buckets("n1", base + 10 * 60_000);
    assert!(store.get_24h_buckets("n1", base - 1).is_empty());
    assert!(chart.iter().all(|b| b.ts >= base - day));
    assert!(chart.iter().all(|b| b.avg_rtt_ms == Some(200.0)));
    assert!(chart.len() <= 3);
    assert!(chart.windows(2).all(|w| w[1].ts - w[0].ts == 300_000));
}

#[test]
fn stability_store_end_to_end_coalesces_excludes_sleep_and_aggregates_all_ranges() {
    let mut store = StabilityStore::empty();
    let t0 = 1_700_000_000_000_i64.div_euclid(HOUR_MS) * HOUR_MS;
    let mk = |ts: i64, state: NodeState, rtt: Option<f64>| StabilitySample {
        ts,
        poll_interval_secs: 10,
        state,
        rtt_ms: rtt,
        rtt_method: rtt.map(|_| "uplink-tcp".into()),
        reason_code: (state != NodeState::Online).then(|| "tun_fake_syn_blocked".into()),
        reason_summary: (state != NodeState::Online).then(|| "全端口探测超时".into()),
        log_snippet: (state != NodeState::Online).then(|| "203.0.113.88 timeout".into()),
        local_offline: false,
    };

    for i in 0..6 {
        store.record_sample("n1", mk(t0 + i * 10_000, NodeState::Online, Some(120.0)));
    }
    store.record_sample("n1", mk(t0 + 60_000, NodeState::Offline, None));
    store.record_sample("n1", mk(t0 + 70_000, NodeState::Offline, None));
    store.on_system_resume(t0 + 70_000, t0 + 2 * HOUR_MS);
    store.record_sample("n1", mk(t0 + 2 * HOUR_MS + 10_000, NodeState::Online, Some(122.0)));
    store.record_sample("n1", mk(t0 + 2 * HOUR_MS + 20_000, NodeState::Online, Some(121.0)));

    let report = store.build_report("n1", "7d", t0 + 2 * HOUR_MS + 30_000, &[]);
    assert_eq!(report.summary.outage_count, 1);
    assert_eq!(report.incidents.len(), 1);
    assert_eq!(report.incidents[0].status, IncidentStatus::Resolved);
    assert!(report.incidents[0].duration_ms < 30_000);
    assert!(report.incidents[0].sleep_excluded_ms >= 2 * HOUR_MS as u64 - 120_000);
    assert!(report.incidents[0].log_snippets.iter().all(|l| !l.contains("203.0.113.88")));
}

#[test]
fn subscription_pipeline_validates_bounds_and_composes_safe_clash_yaml() {
    use native_isp_cockpit_lib::models::CustomConfig;
    use native_isp_cockpit_lib::storage::validate_profile_id;
    use native_isp_cockpit_lib::subscription::{
        compose::compose_clash_yaml, mask_url, parser::parse_subscription_content,
    };

    assert!(validate_profile_id("../secret").is_err());
    assert_eq!(
        mask_url("https://sub.example.com/api/v1?token=very-secret"),
        "https://sub.example.com/•••"
    );

    let raw = "vless://11111111-1111-1111-1111-111111111111@203.0.113.50:443?security=reality&sni=www.cisco.com&pbk=pub123#US-A\ntrojan://pw@198.51.100.8:443#US-A\n";
    let parsed = parse_subscription_content(raw).unwrap();
    assert_eq!(parsed.format, "uri");
    assert_eq!(parsed.proxies.len(), 2);

    let mut cfg = CustomConfig {
        mode: "invalid-mode".into(),
        mixed_port: 0,
        custom_rules: vec!["GEOIP,CN,DIRECT".into()],
        ..CustomConfig::default()
    };
    cfg.normalize();
    assert_eq!(cfg.mode, "rule");
    assert_eq!(cfg.mixed_port, 7897);

    let bad = compose_clash_yaml(&cfg, &parsed.proxies, &[]);
    assert!(bad.issues.iter().any(|i| i.code == "GEOIP_NO_RESOLVE"));

    cfg.custom_rules = vec!["GEOIP,CN,DIRECT,no-resolve".into()];
    let good = compose_clash_yaml(&cfg, &parsed.proxies, &[]);
    assert!(good.issues.is_empty());
    assert_eq!(good.proxy_count, 2);
    assert!(good.yaml.contains("US-A #2"));
    assert!(good.yaml.contains("mixed-port: 7897"));
}

/// 「一键安心」在前端按 DEFAULT_CUSTOM_CONFIG 还原，必须与后端默认值逐字段一致。
#[test]
fn frontend_default_custom_config_mirrors_backend_default() {
    use native_isp_cockpit_lib::models::CustomConfig;
    let ts = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/lib/subscription.ts")).unwrap();
    let start = ts.find("export const DEFAULT_CUSTOM_CONFIG").unwrap();
    let body = &ts[start..];
    let body = &body[body.find('{').unwrap()..=body.find("\n};").unwrap() + 1];
    let json: String = body
        .lines()
        .map(|line| {
            let t = line.trim();
            match t.split_once(": ") {
                Some((key, rest)) if key.chars().all(|c| c.is_ascii_alphanumeric()) => format!("\"{key}\": {rest}"),
                _ => t.to_string(),
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
        .replace(",\n]", "\n]")
        .replace(",\n}", "\n}");
    let frontend: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(frontend, serde_json::to_value(CustomConfig::default()).unwrap());
}

#[test]
fn composed_geosite_tags_exist_in_bundled_geodata() {
    use native_isp_cockpit_lib::subscription::{compose::compose_for_profile, models::CustomConfig};
    let bundle = std::env::var_os("CLEARPATH_GEODATA_DIR");
    let dir = bundle.as_ref().map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/geodata"));
    let dat = match std::fs::read(dir.join("geosite.dat")) {
        Ok(dat) => dat,
        Err(err) if bundle.is_none() && err.kind() == std::io::ErrorKind::NotFound => return,
        Err(err) => panic!("cannot read packaged geosite.dat: {err}"),
    };
    let parsed = native_isp_cockpit_lib::subscription::parser::parse_subscription_content(
        "proxies:\n  - {name: US, type: vless, server: 203.0.113.1, port: 443, uuid: u1, tls: true}\n",
    )
    .unwrap();
    let yaml = compose_for_profile(&CustomConfig::default(), None, None, &parsed.proxies, &[]).yaml;
    let tags: Vec<String> = yaml
        .split("GEOSITE,")
        .skip(1)
        .map(|rest| rest.split([',', ')']).next().unwrap().split('@').next().unwrap().to_ascii_uppercase())
        .collect();
    assert!(tags.iter().any(|t| t == "APPLE-CN"), "{yaml}");
    assert!(tags.iter().any(|t| t == "CATEGORY-AI-!CN"), "{yaml}");
    // DNS nameserver-policy also references geosite:cn,private.
    for tag in tags.into_iter().chain(["PRIVATE".to_string()]) {
        let mut needle = vec![0x0a, u8::try_from(tag.len()).unwrap()];
        needle.extend_from_slice(tag.as_bytes());
        assert!(dat.windows(needle.len()).any(|w| w == needle), "geosite.dat 缺少 {tag}，mihomo 会拒绝整份配置");
    }
}

#[test]
fn legacy_mainland_doh_defaults_migrate_but_user_choices_stay() {
    use native_isp_cockpit_lib::subscription::models::CustomConfig;
    let legacy = |dns: &[&str]| {
        let mut cfg = CustomConfig { direct_dns: dns.iter().map(|s| s.to_string()).collect(), ..CustomConfig::default() };
        cfg.normalize();
        cfg.direct_dns
    };
    assert_eq!(legacy(&["https://dns.alidns.com/dns-query", "https://doh.pub/dns-query"]), CustomConfig::default().direct_dns);
    assert_eq!(legacy(&["https://doh.pub/dns-query"]), vec!["https://doh.pub/dns-query".to_string()]);
}

/// 后端 `AI_SESSION_HOSTS` 新增 AI / OAuth 域名时，前端 `ruleExits.ts` 必须同步覆盖，否则「规则走向」会误复用普通机房出口而非 `aiExit`。
#[test]
fn frontend_ai_suffixes_cover_backend_ai_session_hosts() {
    use native_isp_cockpit_lib::subscription::compose::AI_SESSION_HOSTS;
    let ts = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/lib/ruleExits.ts")).unwrap();
    let block = &ts[ts.find("const AI_SUFFIXES = [").unwrap()..];
    let block = &block[..block.find("];").unwrap()];
    let suffixes: Vec<&str> = block.split('"').skip(1).step_by(2).collect();
    for host in AI_SESSION_HOSTS {
        let covered = suffixes.iter().any(|s| *host == *s || host.strip_suffix(s).is_some_and(|h| h.ends_with('.')));
        assert!(covered, "app/src/lib/ruleExits.ts AI_SUFFIXES 缺少 {host}，会导致规则走向真实出口误显示普通出海 IP");
    }
}

#[test]
fn frontend_config_limits_match_native_preflight() {
    use native_isp_cockpit_lib::subscription::models::{
        MAX_BYPASS_ENTRIES, MAX_CHAINS, MAX_CUSTOM_RULES, MAX_DNS_SERVERS,
        MAX_ENTRY_DNS, MAX_EXTRA_YAML_BYTES, MAX_FAKE_IP_FILTERS,
    };
    let ts = include_str!("../../src/lib/configLimits.ts");
    for (name, limit) in [
        ("customRules", MAX_CUSTOM_RULES),
        ("dnsServers", MAX_DNS_SERVERS),
        ("extraYamlBytes", MAX_EXTRA_YAML_BYTES),
        ("bypass", MAX_BYPASS_ENTRIES),
        ("fakeIpFilter", MAX_FAKE_IP_FILTERS),
        ("chains", MAX_CHAINS),
        ("entryDns", MAX_ENTRY_DNS),
    ] {
        let expected = format!("{name}: {limit},");
        assert!(ts.lines().any(|line| line.trim() == expected), "frontend limit must be {expected}");
    }
}
