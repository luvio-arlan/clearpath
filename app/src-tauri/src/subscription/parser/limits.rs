use super::{drop_info_nodes, parse_raw, ParsedSubscription};

pub const MAX_PARSED_PROXIES: usize = 5000;
pub(in crate::subscription) const LEGACY_LIMIT: usize = 2000;

// Keep one extra valid record so a full last page is distinguishable from a partial import.
// Apply the bound before hiding quota and expiry entries, just as the old reader did.
fn read(raw: &str, existing: bool) -> Result<(ParsedSubscription, bool), String> {
    let parsed = parse_raw(raw, MAX_PARSED_PROXIES + 1)?;
    if parsed.proxies.len() <= MAX_PARSED_PROXIES {
        return Ok((drop_info_nodes(parsed), false));
    }
    if !existing {
        return Err(format!(
            "单份订阅最多支持 {MAX_PARSED_PROXIES} 条节点记录（含流量提示），请拆分后再导入。原配置未更改"
        ));
    }
    // Never strand a previously saved oversized profile or silently change its managed
    // selection. Its original bytes stay intact and the preview carries a warning.
    let old = parse_raw(raw, LEGACY_LIMIT)?;
    Ok((drop_info_nodes(old), true))
}

pub fn parse_subscription_content(raw: &str) -> Result<ParsedSubscription, String> {
    read(raw, false).map(|(parsed, _)| parsed)
}

pub(crate) fn parse_saved_profile(raw: &str) -> Result<ParsedSubscription, String> {
    read(raw, true).map(|(parsed, _)| parsed)
}

pub(in crate::subscription) fn preview_profile(raw: &str) -> Result<(ParsedSubscription, bool), String> {
    read(raw, true)
}

// Reproduce the old count exactly (including filtered rows) instead of weakening
// backup consistency checks for every subscription with 2,000 or more entries.
pub(crate) fn legacy_count_matches(raw: &str, format: &str, expected: usize) -> bool {
    expected <= LEGACY_LIMIT && parse_raw(raw, LEGACY_LIMIT)
        .map(drop_info_nodes)
        .is_ok_and(|old| old.format == format && old.proxies.len() == expected)
}
