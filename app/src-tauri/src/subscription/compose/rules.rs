use super::super::bypass::BypassPlan;
use super::super::models::CustomConfig;
use std::collections::HashSet;

pub(super) fn validate_rule_line(rule: &str) -> bool {
    let trimmed = rule.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return true;
    }
    let upper = trimmed.to_ascii_uppercase();
    if upper.starts_with("MATCH,") {
        return trimmed.split(',').nth(1).is_some_and(|t| !t.trim().is_empty());
    }
    if upper.starts_with("AND,") || upper.starts_with("OR,") || upper.starts_with("NOT,") {
        return trimmed.contains('(') && trimmed.contains(')') && trimmed.rsplit(',').next().is_some_and(|t| !t.trim().is_empty());
    }
    let parts: Vec<&str> = trimmed.split(',').collect();
    parts.len() >= 3
        && parts[0].chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        && !parts[1].trim().is_empty()
        && !parts[2].trim().is_empty()
}

// apple-cn / microsoft@cn / steam@cn / 游戏@cn 不在 geosite:cn 内：App Store、系统更新与游戏下载需走境内 CDN。
pub(super) const CN_DIRECT_RULES: [&str; 8] = [
    "DOMAIN-SUFFIX,cn,DIRECT",
    "GEOSITE,apple-cn,DIRECT",
    "GEOSITE,microsoft@cn,DIRECT",
    "GEOSITE,steam@cn,DIRECT",
    "GEOSITE,category-games@cn,DIRECT",
    "GEOSITE,CN,DIRECT",
    "GEOIP,PRIVATE,DIRECT,no-resolve",
    "GEOIP,CN,DIRECT,no-resolve",
];

// 微信等国内 App 会按出口 IP 下发接入点并直连腾讯境外 IP（AS132203，非 CN GeoIP），
// 一旦经代理拉过列表就长期绕境外中转；按进程整体直连才能根治。macOS 匹配 .app 包内全部子进程。
pub(super) const CN_APP_RULES: [&str; 2] = [
    r"PROCESS-PATH-REGEX,(?i)/(WeChat|QQ|企业微信|WeCom|TencentMeeting|腾讯会议|QQMusic|DingTalk|钉钉|Lark|Feishu|飞书|NeteaseMusic|网易云音乐|BaiduNetdisk[^/]*|百度网盘)\.app/,DIRECT",
    r"PROCESS-NAME-REGEX,(?i)^(Weixin|WeChat[A-Za-z]*|QQ|WXWork|wemeetapp|QQMusic|DingTalk|Feishu|Lark|cloudmusic|BaiduNetdisk)\.exe$,DIRECT",
];

pub(super) const DIRECT_V4: &str = "DIRECT-V4";
pub(super) const RAW_QUIC_BLOCK_RULE: &str = "AND,((NETWORK,UDP),(DST-PORT,443)),REJECT";

/// 仅拦截境外 UDP 443：国内站点的 QUIC 本就直连，拦掉只会让客户端白等回退。
pub(super) fn quic_block_rule(cfg: &CustomConfig) -> &'static str {
    if cfg.cn_direct {
        "AND,((NETWORK,UDP),(DST-PORT,443),(NOT,((OR,((GEOSITE,CN),(GEOIP,CN,no-resolve)))))),REJECT"
    } else {
        RAW_QUIC_BLOCK_RULE
    }
}

/// 当上游存在 IPv6 代理节点但客户端关闭 IPv6（防泄露 / PF 封禁 v6 直出）时，
/// 顶层必须开 `ipv6: true` 才能拨通 IPv6 节点；此时内置 `DIRECT` 会抢拨 AAAA 撞上 PF drop 黑洞，
/// 需将非 IPv6 字面量直连规则统一改走 `DIRECT-V4`（`type: direct, ip-version: ipv4`）。
pub(super) fn rewrite_direct_v4(rule: &str) -> String {
    let trimmed = rule.trim();
    let upper = trimmed.to_ascii_uppercase();
    if upper.starts_with("AND,") || upper.starts_with("OR,") || upper.starts_with("NOT,") {
        if let Some((head, tail)) = trimmed.rsplit_once(',') {
            if tail.trim().eq_ignore_ascii_case("DIRECT") {
                return format!("{head},{DIRECT_V4}");
            }
        }
        return trimmed.to_string();
    }
    if upper.starts_with("MATCH,") || upper.starts_with("FINAL,") {
        if let Some((head, tail)) = trimmed.split_once(',') {
            if tail.trim().eq_ignore_ascii_case("DIRECT") {
                return format!("{head},{DIRECT_V4}");
            }
        }
        return trimmed.to_string();
    }
    let mut parts: Vec<&str> = trimmed.split(',').collect();
    if parts.len() < 3 {
        return trimmed.to_string();
    }
    let kind = parts[0].trim();
    if kind.eq_ignore_ascii_case("IP-CIDR6")
        || (kind.eq_ignore_ascii_case("IP-CIDR") && parts[1].contains(':'))
    {
        return trimmed.to_string();
    }
    if parts[2].trim().eq_ignore_ascii_case("DIRECT") {
        parts[2] = DIRECT_V4;
        return parts.join(",");
    }
    trimmed.to_string()
}

pub(super) fn terminal_index(rules: &[String]) -> Option<usize> {
    rules.iter().position(|r| {
        let upper = r.trim_start().to_ascii_uppercase();
        upper.starts_with("MATCH,") || upper.starts_with("FINAL,")
    })
}

pub(super) fn build_rules(
    cfg: &CustomConfig,
    plan: &BypassPlan,
    fallback_target: &str,
    ai_target: Option<&str>,
    force_direct_v4: bool,
) -> Vec<String> {
    let mut rules: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut push = |rules: &mut Vec<String>, rule: String| {
        let rule = if force_direct_v4 { rewrite_direct_v4(&rule) } else { rule };
        if seen.insert(rule.to_ascii_uppercase()) {
            rules.push(rule);
        }
    };
    for rule in &plan.rules {
        push(&mut rules, rule.clone());
    }
    if cfg.block_quic {
        push(&mut rules, quic_block_rule(cfg).to_string());
    }
    if cfg.cn_direct {
        for rule in CN_APP_RULES {
            push(&mut rules, rule.to_string());
        }
    }
    for custom in &cfg.custom_rules {
        let trimmed = custom.trim();
        if !trimmed.is_empty() && !trimmed.starts_with('#') {
            push(&mut rules, trimmed.to_string());
        }
    }
    let user_match = terminal_index(&rules);
    let guard_from = user_match.unwrap_or(rules.len());
    if let Some(ai_group) = ai_target {
        let mut ai_rules = Vec::with_capacity(2 + super::ai_guard::AI_MANAGED_EXTRA_HOSTS.len());
        push(&mut ai_rules, format!("GEOSITE,category-ai-!cn,{ai_group}"));
        for host in super::ai_guard::AI_MANAGED_EXTRA_HOSTS {
            push(&mut ai_rules, format!("DOMAIN-SUFFIX,{host},{ai_group}"));
        }
        rules.splice(guard_from..guard_from, ai_rules);
    }
    let cn_at = terminal_index(&rules).unwrap_or(rules.len());
    if cfg.cn_direct {
        let mut cn = Vec::new();
        for rule in CN_DIRECT_RULES {
            push(&mut cn, rule.to_string());
        }
        rules.splice(cn_at..cn_at, cn);
    }
    if user_match.is_none() {
        let fallback = if force_direct_v4 && fallback_target.eq_ignore_ascii_case("DIRECT") {
            DIRECT_V4
        } else {
            fallback_target
        };
        rules.push(format!("MATCH,{fallback}"));
        super::ai_guard::insert_guard(&mut rules, guard_from, &HashSet::new(), fallback);
    }
    rules
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dedupes_case_insensitively_and_appends_single_match() {
        let cfg = CustomConfig {
            custom_rules: vec!["domain-suffix,cn,DIRECT".into(), "# note".into()],
            ..CustomConfig::default()
        };
        let plan = BypassPlan { rules: vec!["IP-CIDR,10.0.0.0/8,DIRECT,no-resolve".into()], ..BypassPlan::default() };
        let rules = build_rules(&cfg, &plan, "PROXY", None, false);
        assert_eq!(rules[0], "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve");
        assert_eq!(rules.iter().filter(|r| r.eq_ignore_ascii_case("DOMAIN-SUFFIX,cn,DIRECT")).count(), 1);
        assert_eq!(rules.last().map(String::as_str), Some("MATCH,PROXY"));

        let user_match = CustomConfig { custom_rules: vec!["MATCH,DIRECT".into()], ..CustomConfig::default() };
        assert_eq!(build_rules(&user_match, &BypassPlan::default(), "PROXY", None, false).iter().filter(|r| r.starts_with("MATCH,")).count(), 1);
        let cn_after_user_match = CustomConfig { custom_rules: vec!["MATCH,PROXY".into()], cn_direct: true, ..CustomConfig::default() };
        let built = build_rules(&cn_after_user_match, &BypassPlan::default(), "PROXY", Some("🤖 AI 服务"), false);
        let ai_pos = built.iter().position(|r| r == "GEOSITE,category-ai-!cn,🤖 AI 服务");
        let geosite = built.iter().position(|r| r == "GEOSITE,CN,DIRECT");
        let terminal = built.iter().position(|r| r == "MATCH,PROXY");
        assert!(ai_pos.zip(geosite).is_some_and(|(a, g)| a < g), "{built:?}");
        assert!(geosite.zip(terminal).is_some_and(|(g, m)| g < m), "{built:?}");
        assert_eq!(built.last().map(String::as_str), Some("MATCH,PROXY"));
        assert!(validate_rule_line("AND,((NETWORK,UDP),(DST-PORT,443)),REJECT"));
        assert!(!validate_rule_line("MATCH,"));
    }

    #[test]
    fn quic_fast_reject_precedes_process_lookup_and_cn_apps_go_direct() {
        let cfg = CustomConfig { custom_rules: vec!["PROCESS-NAME,WeChat,PROXY".into()], ..CustomConfig::default() };
        let built = build_rules(&cfg, &BypassPlan::default(), "PROXY", None, false);
        assert!(built[0].contains("(NOT,((OR,((GEOSITE,CN),(GEOIP,CN,no-resolve)))))") && built[0].ends_with(",REJECT"));
        assert_eq!(&built[1..3], &CN_APP_RULES.map(String::from)[..]);
        assert!(CN_APP_RULES.iter().chain([&built[0].as_str()]).all(|r| validate_rule_line(r)));
        assert!(CN_APP_RULES.iter().all(|r| r.split(',').count() == 3), "正则里不得出现逗号");

        let off = build_rules(&CustomConfig { cn_direct: false, ..CustomConfig::default() }, &BypassPlan::default(), "PROXY", None, false);
        assert!(!off.iter().any(|r| r.starts_with("PROCESS-")));
        assert_eq!(off[0], "AND,((NETWORK,UDP),(DST-PORT,443)),REJECT");
    }

    #[test]
    fn direct_v4_rewrite_converts_apps_and_cn_rules_while_preserving_ipv6_cidrs() {
        assert_eq!(rewrite_direct_v4(CN_APP_RULES[0]), CN_APP_RULES[0].replace(",DIRECT", ",DIRECT-V4"));
        assert_eq!(rewrite_direct_v4("GEOIP,CN,DIRECT,no-resolve"), "GEOIP,CN,DIRECT-V4,no-resolve");
        assert_eq!(rewrite_direct_v4("IP-CIDR,10.0.0.0/8,DIRECT,no-resolve"), "IP-CIDR,10.0.0.0/8,DIRECT-V4,no-resolve");
        assert_eq!(rewrite_direct_v4("IP-CIDR6,fc00::/7,DIRECT,no-resolve"), "IP-CIDR6,fc00::/7,DIRECT,no-resolve");
        assert_eq!(rewrite_direct_v4("IP-CIDR6,2001:db8::1/128,DIRECT,no-resolve"), "IP-CIDR6,2001:db8::1/128,DIRECT,no-resolve");
        assert_eq!(rewrite_direct_v4("MATCH,DIRECT"), "MATCH,DIRECT-V4");
        assert_eq!(rewrite_direct_v4("AND,((NETWORK,TCP),(DST-PORT,80)),DIRECT"), "AND,((NETWORK,TCP),(DST-PORT,80)),DIRECT-V4");
    }
}
