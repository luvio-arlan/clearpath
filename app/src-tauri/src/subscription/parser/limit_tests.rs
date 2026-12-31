use super::*;

fn lines(n: usize) -> String {
    let mut body = String::new();
    for i in 0..n {
        body.push_str(&format!("node-{i}.invalid:1080\n"));
    }
    body
}

#[test]
fn five_thousand_lines_are_addressable_and_one_more_is_never_silently_lost() {
    let mut raw = lines(5000);
    let parsed = parse_subscription_content(&raw).unwrap();
    assert_eq!(parsed.proxies.len(), 5000);
    assert_eq!(parsed.proxies.last().unwrap().server, "node-4999.invalid");
    raw.push_str("extra.invalid:1080\n");
    let Err(message) = parse_subscription_content(&raw) else { panic!("truncated input was accepted") };
    assert!(message.contains("5000") && message.contains("拆分"));
    assert!(!message.contains(".invalid"));
}

#[test]
fn clash_rows_that_cannot_be_imported_do_not_displace_later_valid_entries() {
    let mut raw = String::from("proxies:\n  - {name: First, type: http, server: first.invalid, port: 8080}\n");
    raw.push_str(&"  - {}\n".repeat(5001));
    raw.push_str("  - {name: Final, type: http, server: last.invalid, port: 8080}\n");
    assert_eq!(parse_subscription_content(&raw).unwrap().proxies.last().unwrap().name, "Final");
}

#[test]
fn all_formats_observe_the_limit_before_import_or_refresh() {
    let n = MAX_PARSED_PROXIES + 1;
    let yaml = format!("proxies:\n{}", "  - {name: Test, type: http, server: test.invalid, port: 80}\n".repeat(n));
    let surge = format!("[Proxy]\n{}", "QA = http, test.invalid, 8080\n".repeat(n));
    let outbound = r#"{"type":"socks","server":"test.invalid","server_port":1080,"tag":"QA"}"#;
    let singbox = format!(r#"{{"outbounds":[{}]}}"#, vec![outbound; n].join(","));
    for (format, raw) in [("clash", yaml), ("surge", surge), ("sing-box", singbox)] {
        let Err(msg) = parse_subscription_content(&raw) else { panic!("truncated {format}") };
        assert!(msg.contains("5000"), "{format}: {msg}");
        let (previous, limited) = preview_profile(&raw).unwrap();
        assert!(limited);
        assert_eq!(previous.proxies.len(), LEGACY_LIMIT);
        assert_eq!(parse_saved_profile(&raw).unwrap().proxies.len(), LEGACY_LIMIT);
    }
}

#[test]
fn legacy_validation_replays_quota_filtering_without_accepting_arbitrary_counts() {
    let mut raw = String::from("[Proxy]\n剩余流量 = http, demo.invalid, 8080\n");
    raw.push_str(&"Test = http, demo.invalid, 80\n".repeat(2050));
    let (preview, limited) = preview_profile(&raw).unwrap();
    assert!(!limited);
    assert_eq!(preview.proxies.len(), 2050);
    assert!(legacy_count_matches(&raw, "surge", 1999));
    assert!(!legacy_count_matches(&raw, "surge", 2000));
    assert!(!legacy_count_matches(&raw, "clash", 1999));
}

#[tokio::test]
async fn oversize_preview_remains_marked_after_cache_hits_and_strict_import_rejects_it() {
    use crate::subscription::preview_cache;
    let raw = lines(MAX_PARSED_PROXIES + 1);
    let empty = HashSet::new();
    for _ in 0..2 {
        let (nodes, warning) = preview_cache::nodes(&raw, &empty).unwrap();
        assert_eq!(nodes.len(), LEGACY_LIMIT);
        assert!(warning.as_deref().is_some_and(|x| x.contains("旧版")));
    }
    assert!(preview_cache::parse_input(raw).await.is_err());
    assert!(preview_cache::nodes("", &empty).is_err());
}

#[test]
fn generated_suffixes_stay_unique_when_original_names_already_contain_numbers() {
    use crate::subscription::{compose::compose_clash_yaml, models::CustomConfig};
    let mut raw = String::from("proxies:\n");
    for name in ["Test", "Test #2", "Test", "Test #2", "Test #4", "Test"] {
        raw.push_str(&format!("  - {{name: '{name}', type: http, server: n.invalid, port: 80}}\n"));
    }
    let parsed = parse_subscription_content(&raw).unwrap();
    let out = compose_clash_yaml(&CustomConfig::default(), &parsed.proxies, &[]);
    let yaml: yaml_serde::Value = yaml_serde::from_str(&out.yaml).unwrap();
    let names: Vec<_> = yaml["proxies"].as_sequence().unwrap().iter()
        .take(6)
        .map(|p| p["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Test", "Test #2", "Test #3", "Test #2 #2", "Test #4", "Test #5"]);
}
