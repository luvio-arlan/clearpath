use std::collections::HashSet;

/// AI 核心会话、API、IDE Agent 与登录/实名验证域名：
/// 1) 绝不允许被上游规则送往直连（暴露本机真实 IP 触发封号/锁区）；
/// 2) 当订阅定义了独立 AI 策略组时，未显式分组的附属/OAuth/KYC 域名自动对齐到同一 AI 出口，防止会话内跨国/跨 ASN 漂移。
pub const AI_SESSION_HOSTS: &[&str] = &[
    // OpenAI / Codex / Sora
    "chatgpt.com",
    "openai.com",
    "oaistatic.com",
    "oaiusercontent.com",
    "sora.com",
    // Anthropic / Claude / Claude Code + OAuth
    "claude.ai",
    "claude.com",
    "anthropic.com",
    "claudeusercontent.com",
    "anthropic.auth0.com",
    // Google Gemini / AI Studio / Antigravity / DeepMind / NotebookLM
    "gemini.google.com",
    "generativelanguage.googleapis.com",
    "aistudio.google.com",
    "ai.google.dev",
    "makersuite.google.com",
    "notebooklm.google.com",
    "notebooklm.google",
    "jules.google.com",
    "idx.google.com",
    "opal.google.com",
    "deepmind.com",
    "deepmind.google",
    "alkalimakersuite-pa.clients6.google.com",
    // Meta Muse / Meta AI + Accounts Center
    "muse.ai",
    "meta.ai",
    "metaaiusercontent.com",
    "auth.meta.com",
    "accountscenter.meta.com",
    // AI Coding IDEs & Model Platforms
    "cursor.com",
    "cursor.sh",
    "cursor-cdn.com",
    "cursorapi.com",
    "githubcopilot.com",
    "copilot-proxy.githubusercontent.com",
    "codeium.com",
    "windsurf.com",
    "openrouter.ai",
    "perplexity.ai",
    "pplx.ai",
    "x.ai",
    "grok.com",
    "huggingface.co",
    "hf.co",
    "groq.com",
    "mistral.ai",
    "poe.com",
    "cohere.com",
    "replicate.com",
    "together.xyz",
    "fireworks.ai",
    // AI KYC & Challenge Providers
    "withpersona.com",
    "arkoselabs.com",
];

/// 通用人机验证域名：必须防直连泄露，但保留在网页主代理组以免普通站点 cf_clearance 与访问出口不一致。
pub(crate) const AI_CHALLENGE_HOSTS: &[&str] = &[
    "challenges.cloudflare.com",
    "hcaptcha.com",
    "yoti.com",
];

/// 托管精简模式下 `GEOSITE,category-ai-!cn` 未覆盖的 OAuth / KYC / 静态与 IDE 附属域。
pub(crate) const AI_MANAGED_EXTRA_HOSTS: &[&str] = &[
    "anthropic.auth0.com",
    "claudeusercontent.com",
    "oaistatic.com",
    "oaiusercontent.com",
    "sora.com",
    "notebooklm.google",
    "jules.google.com",
    "idx.google.com",
    "opal.google.com",
    "deepmind.google",
    "alkalimakersuite-pa.clients6.google.com",
    "auth.meta.com",
    "accountscenter.meta.com",
    "cursor-cdn.com",
    "cursorapi.com",
    "copilot-proxy.githubusercontent.com",
    "windsurf.com",
    "withpersona.com",
    "arkoselabs.com",
];

const CLAUDE_ECOSYSTEM: &[&str] = &["claude.ai", "claude.com", "anthropic.com", "claudeusercontent.com", "anthropic.auth0.com"];
const OPENAI_ECOSYSTEM: &[&str] = &["chatgpt.com", "openai.com", "oaistatic.com", "oaiusercontent.com", "sora.com", "arkoselabs.com"];

fn suffix_match(host: &str, suffix: &str) -> bool {
    host == suffix || host.strip_suffix(suffix).is_some_and(|head| head.ends_with('.'))
}

pub fn is_ai_session_host(raw: &str) -> bool {
    let host = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    AI_SESSION_HOSTS.iter().any(|s| suffix_match(&host, s))
}

fn is_verification_only_host(host: &str) -> bool {
    matches!(
        host,
        "anthropic.auth0.com"
            | "auth.meta.com"
            | "accountscenter.meta.com"
            | "withpersona.com"
            | "arkoselabs.com"
            | "challenges.cloudflare.com"
            | "hcaptcha.com"
            | "yoti.com"
    )
}

fn geosite_covers(site: &str, host: &str) -> bool {
    let site = site.to_ascii_lowercase();
    let meta = host == "muse.ai"
        || host == "meta.ai"
        || host == "metaaiusercontent.com"
        || host.ends_with(".meta.com");
    if site == "meta" && meta {
        return true;
    }
    if is_verification_only_host(host) {
        return false;
    }
    let google = host.ends_with("google.com") || host.ends_with("googleapis.com") || host.ends_with(".google") || host == "ai.google.dev";
    let openai = host.contains("openai") || host.contains("chatgpt") || host.starts_with("oai") || host == "sora.com";
    let claude = host.contains("claude") || host.contains("anthropic");
    (site.contains("openai") && openai)
        || ((site.contains("anthropic") || site.contains("claude")) && claude)
        || (site.contains("gemini") && google)
        || (site == "google" && google)
        || (site == "cursor" && host.starts_with("cursor"))
        || (site == "perplexity" && (host == "perplexity.ai" || host == "pplx.ai"))
        || (site == "xai" && (host == "x.ai" || host == "grok.com"))
        || (site == "github" && (host == "githubcopilot.com" || host.ends_with("githubusercontent.com")))
        || site.starts_with("category-ai")
}

#[derive(Clone, Debug)]
struct Hit {
    idx: usize,
    target: String,
    terminal: bool,
}

/// 静态求值首条命中规则的出站目标；无法静态判定的规则（RULE-SET、逻辑组合、IP 类）跳过。
fn first_hit(rules: &[String], host: &str) -> Option<Hit> {
    rules.iter().enumerate().find_map(|(idx, rule)| {
        let parts: Vec<&str> = rule.split(',').map(str::trim).collect();
        let kind = parts.first()?.to_ascii_uppercase();
        let (hit, target, terminal) = match kind.as_str() {
            "MATCH" | "FINAL" => (true, *parts.get(1)?, true),
            "DOMAIN" => (parts.get(1)?.eq_ignore_ascii_case(host), *parts.get(2)?, false),
            "DOMAIN-SUFFIX" => (suffix_match(host, &parts.get(1)?.to_ascii_lowercase()), *parts.get(2)?, false),
            "DOMAIN-KEYWORD" => (host.contains(&parts.get(1)?.to_ascii_lowercase()), *parts.get(2)?, false),
            "GEOSITE" => (geosite_covers(parts.get(1)?, host), *parts.get(2)?, false),
            _ => (false, "", false),
        };
        hit.then(|| Hit { idx, target: target.to_string(), terminal })
    })
}

fn is_direct_name(t: &str) -> bool {
    t.eq_ignore_ascii_case("DIRECT") || t.eq_ignore_ascii_case(super::rules::DIRECT_V4)
}

fn explicit_ai_group(rules: &[String], from: usize, is_direct: &impl Fn(&str) -> bool, host: &str) -> Option<String> {
    let h = first_hit(rules, host)?;
    (h.idx >= from && !h.terminal && !is_direct(&h.target)).then_some(h.target)
}

fn preferred_group_for<'a>(
    host: &str,
    claude_group: Option<&'a str>,
    openai_group: Option<&'a str>,
    unified_group: Option<&'a str>,
) -> Option<&'a str> {
    if CLAUDE_ECOSYSTEM.contains(&host) {
        claude_group.or(unified_group)
    } else if OPENAI_ECOSYSTEM.contains(&host) {
        openai_group.or(unified_group)
    } else {
        unified_group
    }
}

/// 1) 任何 AI / 验证域名若被上游规则（`idx >= from`）送往直连，立即插入代理护栏并返回受保护域名列表；
/// 2) 若上游订阅为 OpenAI / Claude 设立了独立于主分组 `proxy` 的专线组，将漏入 `MATCH` 兜底的同会话 OAuth / KYC / AI 域名对齐至该专线组。
pub(crate) fn insert_guard(
    rules: &mut Vec<String>,
    from: usize,
    direct_groups: &HashSet<String>,
    proxy: &str,
) -> Vec<&'static str> {
    if is_direct_name(proxy) {
        return Vec::new();
    }
    let is_direct = |t: &str| is_direct_name(t) || direct_groups.contains(t);
    let openai_group = explicit_ai_group(rules, from, &is_direct, "chatgpt.com")
        .or_else(|| explicit_ai_group(rules, from, &is_direct, "openai.com"));
    let claude_group = explicit_ai_group(rules, from, &is_direct, "claude.ai")
        .or_else(|| explicit_ai_group(rules, from, &is_direct, "anthropic.com"));
    let unified_group = match (&openai_group, &claude_group) {
        (Some(a), Some(b)) if a == b && a != proxy => Some(a.clone()),
        _ => None,
    };

    let mut guarded: Vec<&'static str> = Vec::new();
    let mut insertions: Vec<String> = Vec::new();

    for host in AI_SESSION_HOSTS.iter().chain(AI_CHALLENGE_HOSTS.iter()).copied() {
        let Some(hit) = first_hit(rules, host) else { continue };
        if hit.idx < from {
            continue;
        }
        let family = if AI_SESSION_HOSTS.contains(&host) {
            preferred_group_for(host, claude_group.as_deref(), openai_group.as_deref(), unified_group.as_deref())
        } else {
            None
        };
        if is_direct(&hit.target) {
            guarded.push(host);
            insertions.push(format!("DOMAIN-SUFFIX,{host},{}", family.unwrap_or(proxy)));
        } else if hit.terminal {
            if let Some(ai_target) = family.filter(|g| *g != hit.target) {
                insertions.push(format!("DOMAIN-SUFFIX,{host},{ai_target}"));
            }
        }
    }

    let at = from.min(rules.len());
    if !insertions.is_empty() {
        rules.splice(at..at, insertions);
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
        let total = AI_SESSION_HOSTS.len() + AI_CHALLENGE_HOSTS.len();
        assert_eq!(insert_guard(&mut whitelist, 0, &HashSet::new(), "Proxy").len(), total);
        assert!(whitelist.iter().take(total).all(|x| x.ends_with(",Proxy")));
    }

    #[test]
    fn respects_user_rules_and_pins_oauth_and_ecosystem_to_dedicated_ai_groups() {
        let mut user = rules(&["DOMAIN-SUFFIX,claude.ai,DIRECT", "MATCH,Proxy"]);
        assert!(insert_guard(&mut user, 1, &HashSet::new(), "Proxy").is_empty(), "user chose direct on purpose");

        let mut grouped = rules(&["GEOSITE,openai,🤖 OpenAI", "DOMAIN-KEYWORD,claude,🤖 AI", "MATCH,🎯 全球直连"]);
        let direct: HashSet<String> = ["🎯 全球直连".to_string()].into();
        let hit = insert_guard(&mut grouped, 0, &direct, "🚀 节点选择");
        assert!(!hit.contains(&"chatgpt.com") && !hit.contains(&"claude.ai"));
        assert!(hit.contains(&"gemini.google.com"), "MATCH to a direct-only group still leaks Gemini");
        assert!(grouped.contains(&"DOMAIN-SUFFIX,anthropic.auth0.com,🤖 AI".to_string()));
        assert!(grouped.contains(&"DOMAIN-SUFFIX,arkoselabs.com,🤖 OpenAI".to_string()));

        let mut unified = rules(&["GEOSITE,openai,🤖 AI", "GEOSITE,anthropic,🤖 AI", "MATCH,HK-Fast"]);
        assert!(insert_guard(&mut unified, 0, &HashSet::new(), "HK-Fast").is_empty(), "not a direct leak");
        assert!(unified.contains(&"DOMAIN-SUFFIX,anthropic.auth0.com,🤖 AI".to_string()));
        assert!(unified.contains(&"DOMAIN-SUFFIX,withpersona.com,🤖 AI".to_string()));
        assert!(unified.contains(&"DOMAIN-SUFFIX,gemini.google.com,🤖 AI".to_string()));
        assert!(unified.contains(&"DOMAIN-SUFFIX,muse.ai,🤖 AI".to_string()));
        assert!(unified.contains(&"DOMAIN-SUFFIX,auth.meta.com,🤖 AI".to_string()));
        assert!(unified.contains(&"DOMAIN-SUFFIX,cursor.com,🤖 AI".to_string()));
        assert!(!unified.contains(&"DOMAIN-SUFFIX,challenges.cloudflare.com,🤖 AI".to_string()));

        let mut meta_full = rules(&["GEOSITE,category-ai-!cn,🤖 AI", "GEOSITE,meta,🤖 AI", "MATCH,HK-Fast"]);
        assert!(insert_guard(&mut meta_full, 0, &HashSet::new(), "HK-Fast").is_empty());
        assert!(!meta_full.contains(&"DOMAIN-SUFFIX,auth.meta.com,🤖 AI".to_string()));

        let mut safe = rules(&["GEOSITE,CN,DIRECT", "MATCH,Proxy"]);
        assert!(insert_guard(&mut safe, 0, &HashSet::new(), "Proxy").is_empty());
        assert!(insert_guard(&mut rules(&["MATCH,DIRECT"]), 0, &HashSet::new(), "DIRECT").is_empty());
        assert!(!suffix_match("notclaude.ai", "claude.ai"));
    }
}
