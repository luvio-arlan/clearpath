use super::models::ParsedProxyPreview;
use super::parser::{parse_subscription_content, preview_profile, ParsedSubscription, LEGACY_LIMIT, MAX_PARSED_PROXIES};
use sha2::{Digest, Sha256};
use std::collections::{HashSet, VecDeque};
use std::sync::{Arc, Mutex};

struct Preview {
    digest: [u8; 32],
    nodes: Vec<ParsedProxyPreview>,
    legacy: bool,
}

// Only public preview fields are cached. Avoid cloning thousands of records under the cache lock.
static CACHE: Mutex<VecDeque<Arc<Preview>>> = Mutex::new(VecDeque::new());
const MAX_PROFILES: usize = 12;
const MAX_NODES: usize = 2 * MAX_PARSED_PROXIES;

fn remember(digest: [u8; 32], parsed: &ParsedSubscription, legacy: bool) -> Arc<Preview> {
    let empty = HashSet::new();
    let nodes = parsed.proxies.iter().enumerate().map(|(i, p)| p.to_preview(i, &empty)).collect();
    let entry = Arc::new(Preview { digest, nodes, legacy });
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    cache.retain(|item| item.digest != digest);
    cache.push_front(Arc::clone(&entry));
    while cache.len() > MAX_PROFILES || cache.iter().map(|e| e.nodes.len()).sum::<usize>() > MAX_NODES {
        cache.pop_back();
    }
    entry
}

/// Parse large sources off the network executor and reuse the validated result for the first preview.
pub(super) async fn parse_input(raw: String) -> Result<(String, ParsedSubscription), String> {
    tokio::task::spawn_blocking(move || {
        let parsed = parse_subscription_content(&raw)?;
        remember(Sha256::digest(raw.as_bytes()).into(), &parsed, false);
        Ok((raw, parsed))
    })
    .await
    .map_err(|_| "解析订阅时发生错误，原配置未更改".to_string())?
}

pub(super) fn nodes(raw: &str, hosts: &HashSet<String>) -> Result<(Vec<ParsedProxyPreview>, Option<String>), String> {
    let digest: [u8; 32] = Sha256::digest(raw.as_bytes()).into();
    let cached = {
        let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        let pos = cache.iter().position(|item| item.digest == digest);
        pos.and_then(|i| cache.remove(i)).inspect(|entry| cache.push_front(Arc::clone(entry)))
    };
    let entry = match cached {
        Some(preview) => preview,
        None => {
            let (parsed, legacy) = preview_profile(raw)?;
            remember(digest, &parsed, legacy)
        }
    };
    let mut nodes = entry.nodes.clone();
    for node in &mut nodes {
        node.already_in_fleet = hosts.contains(&node.server);
    }
    let warning = entry.legacy.then(|| format!(
        "旧订阅超过 {MAX_PARSED_PROXIES} 条，预览和托管沿用旧版 {LEGACY_LIMIT} 条上限。原文已保留，请拆分后重新导入"
    ));
    Ok((nodes, warning))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn previews_follow_content_and_fleet_changes_independently() {
        let raw = "proxies:\n  - {name: First, type: http, server: demo.invalid, port: 8080}\n";
        let hosts = HashSet::from(["demo.invalid".to_string()]);
        assert!(nodes(raw, &hosts).unwrap().0[0].already_in_fleet);
        assert!(!nodes(raw, &HashSet::new()).unwrap().0[0].already_in_fleet);
        assert_eq!(nodes(&raw.replace("First", "Second"), &hosts).unwrap().0[0].name, "Second");
    }
}
