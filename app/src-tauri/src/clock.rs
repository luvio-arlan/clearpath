use time::{format_description::well_known::Rfc3339, OffsetDateTime, UtcOffset};

pub fn millis(dt: OffsetDateTime) -> i64 {
    dt.unix_timestamp_nanos().div_euclid(1_000_000) as i64
}

pub fn now_ms() -> i64 {
    millis(OffsetDateTime::now_utc())
}

/// Wall-clock timestamps can move backwards after a clock correction or restore.
pub fn is_fresh(now: i64, timestamp: i64, ttl_ms: i64) -> bool {
    (0..ttl_ms).contains(&now.saturating_sub(timestamp))
}

pub fn parse(s: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(s, &Rfc3339).ok()
}

pub fn from_ms(ms: i64) -> Option<OffsetDateTime> {
    OffsetDateTime::from_unix_timestamp_nanos(i128::from(ms) * 1_000_000).ok()
}

pub fn local(dt: OffsetDateTime) -> OffsetDateTime {
    UtcOffset::local_offset_at(dt).ok().and_then(|offset| dt.checked_to_offset(offset)).unwrap_or(dt)
}

pub fn rfc3339(dt: OffsetDateTime) -> String {
    dt.format(&Rfc3339).unwrap_or_else(|_| dt.to_string())
}

pub fn now_rfc3339() -> String {
    rfc3339(OffsetDateTime::now_utc())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn freshness_excludes_future_expired_and_overflowing_timestamps() {
        assert!(is_fresh(100, 100, 5));
        assert!(is_fresh(100, 96, 5));
        assert!(!is_fresh(100, 95, 5));
        assert!(!is_fresh(100, 101, 5));
        assert!(!is_fresh(i64::MAX, i64::MIN, 5));
        assert!(!is_fresh(100, 100, 0));
    }

    #[test]
    fn timestamps_preserve_offsets_precision_and_negative_epoch_rounding() {
        let old = parse("2026-12-13T01:23:45.123456789+08:00").unwrap();
        assert_eq!(old, parse("2026-12-12T17:23:45.123456789Z").unwrap());
        assert_eq!(parse(&rfc3339(old)), Some(old));
        assert_eq!(millis(parse("1969-12-31T23:59:59.999999Z").unwrap()), -1);
        for ms in [-1, 0, 1, millis(old)] {
            assert_eq!(parse(&rfc3339(from_ms(ms).unwrap())).map(millis), Some(ms));
        }
        assert!(parse("2026-02-30T00:00:00Z").is_none());
        assert!(parse("2026-12-13T01:23:45").is_none());
        assert!(from_ms(i64::MAX).is_none());
    }
}
