use super::models::ParsedProxyPreview;
use super::parser::parse_subscription_content;
use sha2::{Digest, Sha256};
use std::collections::{HashSet, VecDeque};
use std::sync::Mutex;

struct Preview {
    digest: [u8; 32],
    nodes: Vec<ParsedProxyPreview>,
}

// Keep only public preview fields. Recalculate fleet membership for the caller's current VPS list.
static CACHE: Mutex<VecDeque<Preview>> = Mutex::new(VecDeque::new());
const MAX_PROFILES: usize = 12;
const MAX_NODES: usize = 8000;

pub(super) fn nodes(raw: &str, hosts: &HashSet<String>) -> Vec<ParsedProxyPreview> {
    let digest: [u8; 32] = Sha256::digest(raw.as_bytes()).into();
    let cached = {
        let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        let pos = cache.iter().position(|item| item.digest == digest);
        pos.and_then(|i| cache.remove(i)).map(|entry| {
            let result = entry.nodes.clone();
            cache.push_front(entry);
            result
        })
    };
    let mut nodes = cached.unwrap_or_else(|| {
        let Ok(parsed) = parse_subscription_content(raw) else { return Vec::new() };
        let empty = HashSet::new();
        let nodes: Vec<_> = parsed.proxies.iter().enumerate().map(|(i, p)| p.to_preview(i, &empty)).collect();
        let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        cache.retain(|item| item.digest != digest);
        cache.push_front(Preview { digest, nodes: nodes.clone() });
        while cache.len() > MAX_PROFILES || cache.iter().map(|e| e.nodes.len()).sum::<usize>() > MAX_NODES {
            cache.pop_back();
        }
        nodes
    });
    for node in &mut nodes {
        node.already_in_fleet = hosts.contains(&node.server);
    }
    nodes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn previews_follow_content_and_fleet_changes_independently() {
        let raw = "proxies:\n  - {name: First, type: http, server: demo.invalid, port: 8080}\n";
        let hosts = HashSet::from(["demo.invalid".to_string()]);
        assert!(nodes(raw, &hosts)[0].already_in_fleet);
        assert!(!nodes(raw, &HashSet::new())[0].already_in_fleet);
        assert_eq!(nodes(&raw.replace("First", "Second"), &hosts)[0].name, "Second");
    }
}
