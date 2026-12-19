use std::collections::HashSet;

// AI 服务入口域名：任一被上游规则判为直连都会以本机真实 IP 访问，直接触发风控。
pub(crate) const AI_HOSTS: &[&str] = &[
    "chatgpt.com",
    "openai.com",
    "oaistatic.com",
    "oaiusercontent.com",
    "claude.ai",
    "claude.com",
    "anthropic.com",
    "gemini.google.com",
    "generativelanguage.googleapis.com",
    "aistudio.google.com",
];

fn suffix_match(host: &str, suffix: &str) -> bool {
    host == suffix || host.strip_suffix(suffix).is_some_and(|head| head.ends_with('.'))
}

fn geosite_covers(site: &str, host: &str) -> bool {
    let site = site.to_ascii_lowercase();
    let google = host.ends_with("google.com") || host.ends_with("googleapis.com");
    (site.contains("openai") && (host.contains("openai") || host.contains("chatgpt") || host.contains("oai")))
        || ((site.contains("anthropic") || site.contains("claude")) && (host.contains("claude") || host.contains("anthropic")))
        || (site.contains("gemini") && google)
        || (site == "google" && google)
        || site.starts_with("category-ai")
}

/// 静态求值首条命中规则的出站目标；无法静态判定的规则（RULE-SET、逻辑组合、IP 类）跳过。
fn first_target(rules: &[String], host: &str) -> Option<(usize, String)> {
    rules.iter().enumerate().find_map(|(idx, rule)| {
        let parts: Vec<&str> = rule.split(',').map(str::trim).collect();
        let kind = parts.first()?.to_ascii_uppercase();
        let (hit, target) = match kind.as_str() {
            "MATCH" | "FINAL" => (true, parts.get(1)?),
            "DOMAIN" => (parts.get(1)?.eq_ignore_ascii_case(host), parts.get(2)?),
            "DOMAIN-SUFFIX" => (suffix_match(host, &parts.get(1)?.to_ascii_lowercase()), parts.get(2)?),
            "DOMAIN-KEYWORD" => (host.contains(&parts.get(1)?.to_ascii_lowercase()), parts.get(2)?),
            "GEOSITE" => (geosite_covers(parts.get(1)?, host), parts.get(2)?),
            _ => (false, &""),
        };
        hit.then(|| (idx, (*target).to_string()))
    })
}

/// 仅当 AI 域名的首条命中落在 `from` 之后（上游订阅或内置规则）且目标等效直连时，
/// 在 `from` 处插入代理护栏；用户自定义规则与订阅自带的 AI 分组保持原样。
pub(crate) fn insert_guard(rules: &mut Vec<String>, from: usize, direct_groups: &HashSet<String>, proxy: &str) -> Vec<&'static str> {
    let is_direct_name = |t: &str| {
        t.eq_ignore_ascii_case("DIRECT") || t.eq_ignore_ascii_case(super::rules::DIRECT_V4)
    };
    if is_direct_name(proxy) {
        return Vec::new();
    }
    let is_direct = |t: &str| is_direct_name(t) || direct_groups.contains(t);
    let guarded: Vec<&'static str> = AI_HOSTS
        .iter()
        .copied()
        .filter(|host| first_target(rules, host).is_some_and(|(idx, target)| idx >= from && is_direct(&target)))
        .collect();
    let at = from.min(rules.len());
    for (offset, host) in guarded.iter().enumerate() {
        rules.insert(at + offset, format!("DOMAIN-SUFFIX,{host},{proxy}"));
    }
    guarded
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn guards_ai_hosts_that_upstream_rules_would_send_direct() {
        let mut r = rules(&["DOMAIN-SUFFIX,openai.com,DIRECT", "MATCH,Proxy"]);
        let hit = insert_guard(&mut r, 0, &HashSet::new(), "Proxy");
        assert_eq!(hit, vec!["openai.com"]);
        assert_eq!(r[0], "DOMAIN-SUFFIX,openai.com,Proxy");
        assert_eq!(r.len(), 3);

        let mut whitelist = rules(&["GEOSITE,CN,DIRECT", "MATCH,DIRECT"]);
        assert_eq!(insert_guard(&mut whitelist, 0, &HashSet::new(), "Proxy").len(), AI_HOSTS.len());
        assert!(whitelist.iter().take(AI_HOSTS.len()).all(|x| x.ends_with(",Proxy")));
    }

    #[test]
    fn respects_user_rules_and_dedicated_ai_groups() {
        let mut user = rules(&["DOMAIN-SUFFIX,claude.ai,DIRECT", "MATCH,Proxy"]);
        assert!(insert_guard(&mut user, 1, &HashSet::new(), "Proxy").is_empty(), "user chose direct on purpose");

        let mut grouped = rules(&["GEOSITE,openai,🤖 OpenAI", "DOMAIN-KEYWORD,claude,🤖 AI", "MATCH,🎯 全球直连"]);
        let direct: HashSet<String> = ["🎯 全球直连".to_string()].into();
        let hit = insert_guard(&mut grouped, 0, &direct, "🚀 节点选择");
        assert!(!hit.contains(&"chatgpt.com") && !hit.contains(&"claude.ai"));
        assert!(hit.contains(&"gemini.google.com"), "MATCH to a direct-only group still leaks Gemini");

        let mut safe = rules(&["GEOSITE,CN,DIRECT", "MATCH,Proxy"]);
        assert!(insert_guard(&mut safe, 0, &HashSet::new(), "Proxy").is_empty());
        assert!(insert_guard(&mut rules(&["MATCH,DIRECT"]), 0, &HashSet::new(), "DIRECT").is_empty());
        assert!(!suffix_match("notclaude.ai", "claude.ai"));
    }
}
