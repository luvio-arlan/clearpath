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

pub(super) fn build_rules(cfg: &CustomConfig, plan: &BypassPlan, fallback_target: &str) -> Vec<String> {
    let mut rules: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut push = |rules: &mut Vec<String>, rule: String| {
        if seen.insert(rule.to_ascii_uppercase()) {
            rules.push(rule);
        }
    };
    for rule in &plan.rules {
        push(&mut rules, rule.clone());
    }
    if cfg.block_quic {
        push(&mut rules, "AND,((NETWORK,UDP),(DST-PORT,443)),REJECT".to_string());
    }
    for custom in &cfg.custom_rules {
        let trimmed = custom.trim();
        if !trimmed.is_empty() && !trimmed.starts_with('#') {
            push(&mut rules, trimmed.to_string());
        }
    }
    let guard_from = rules.len();
    if cfg.cn_direct {
        push(&mut rules, "DOMAIN-SUFFIX,cn,DIRECT".to_string());
        push(&mut rules, "GEOSITE,CN,DIRECT".to_string());
        push(&mut rules, "GEOIP,PRIVATE,DIRECT,no-resolve".to_string());
        push(&mut rules, "GEOIP,CN,DIRECT,no-resolve".to_string());
    }
    if !rules.iter().any(|r| r.to_ascii_uppercase().starts_with("MATCH,")) {
        rules.push(format!("MATCH,{fallback_target}"));
    }
    super::ai_guard::insert_guard(&mut rules, guard_from, &HashSet::new(), fallback_target);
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
        let rules = build_rules(&cfg, &plan, "PROXY");
        assert_eq!(rules[0], "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve");
        assert_eq!(rules.iter().filter(|r| r.eq_ignore_ascii_case("DOMAIN-SUFFIX,cn,DIRECT")).count(), 1);
        assert_eq!(rules.last().map(String::as_str), Some("MATCH,PROXY"));

        let user_match = CustomConfig { custom_rules: vec!["MATCH,DIRECT".into()], ..CustomConfig::default() };
        assert_eq!(build_rules(&user_match, &BypassPlan::default(), "PROXY").iter().filter(|r| r.starts_with("MATCH,")).count(), 1);
        assert!(validate_rule_line("AND,((NETWORK,UDP),(DST-PORT,443)),REJECT"));
        assert!(!validate_rule_line("MATCH,"));
    }
}
