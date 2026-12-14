//! 主机侧计费流量：通过 SSH 读取 vnstat 每日收发，按节点账单周期汇总。
use crate::models::NodeConfig;
use crate::ssh::{self, SshMode};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const VNSTAT_CACHE_TTL: Duration = Duration::from_secs(300);
type VnstatCacheMap = HashMap<String, (Instant, Option<u64>)>;
static VNSTAT_CACHE: OnceLock<Mutex<VnstatCacheMap>> = OnceLock::new();

pub fn forget(node_id: &str) {
    if let Some(cache) = VNSTAT_CACHE.get() {
        let mut guard = cache.lock().unwrap_or_else(|p| p.into_inner());
        guard.remove(node_id);
    }
}

type Ymd = (i64, u32, u32);

fn days_in_month(year: i64, month: u32) -> u32 {
    match month {
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// 账单周期起点：与前端 billingCycle 一致，重置日超出当月天数时取月末。
fn cycle_start(today: Ymd, reset_day: u32) -> Ymd {
    let reset = reset_day.clamp(1, 31);
    let (y, m, d) = today;
    let this_month = reset.min(days_in_month(y, m));
    if d >= this_month {
        return (y, m, this_month);
    }
    let (py, pm) = if m == 1 { (y - 1, 12) } else { (y, m - 1) };
    (py, pm, reset.min(days_in_month(py, pm)))
}

fn vnstat_day(entry: &Value) -> Option<(Ymd, u64)> {
    let date = entry.get("date")?;
    let ymd = (
        date.get("year")?.as_i64()?,
        u32::try_from(date.get("month")?.as_u64()?).ok()?,
        u32::try_from(date.get("day")?.as_u64()?).ok()?,
    );
    let rx = entry.get("rx").and_then(Value::as_u64).unwrap_or(0);
    let tx = entry.get("tx").and_then(Value::as_u64).unwrap_or(0);
    Some((ymd, rx.saturating_add(tx)))
}

/// 按账单周期（重置日起，以 VPS 本地日期为准）汇总 vnstat 每日收发，取流量最大的非回环网卡。
fn parse_vnstat_cycle_bytes(raw: &str, reset_day: u32) -> Option<u64> {
    let val: Value = serde_json::from_str(raw.trim()).ok()?;
    val.get("interfaces")?
        .as_array()?
        .iter()
        .filter(|iface| iface.get("name").and_then(Value::as_str) != Some("lo"))
        .filter_map(|iface| {
            let days: Vec<(Ymd, u64)> = iface
                .get("traffic")?
                .get("day")?
                .as_array()?
                .iter()
                .filter_map(vnstat_day)
                .collect();
            let today = days.iter().map(|(d, _)| *d).max()?;
            let start = cycle_start(today, reset_day);
            let total = days
                .iter()
                .filter(|(d, _)| *d >= start)
                .fold(0u64, |acc, (_, b)| acc.saturating_add(*b));
            (total > 0).then_some(total)
        })
        .max()
}

pub async fn fetch_cycle_bytes(node: &NodeConfig, force_refresh: bool) -> Option<u64> {
    if node.ssh_port == 0 || node.ssh_user.trim().is_empty() {
        return None;
    }
    if !force_refresh {
        if let Some((at, val)) = VNSTAT_CACHE
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .ok()
            .and_then(|m| m.get(&node.id).copied())
        {
            if at.elapsed() < VNSTAT_CACHE_TTL {
                return val;
            }
        }
    }
    let cmd = ssh::command(
        node,
        SshMode::Multiplexed { persist_secs: 60 },
        &[],
        "vnstat --json d 62 2>/dev/null || true",
    )
    .ok()?;
    let parsed = ssh::run_output_bounded(cmd, Duration::from_secs(6), 64 * 1024)
        .await
        .ok()
        .filter(|out| out.status.success())
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .and_then(|text| parse_vnstat_cycle_bytes(&text, node.reset_day));
    if let Ok(mut m) = VNSTAT_CACHE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
    {
        m.insert(node.id.clone(), (Instant::now(), parsed));
    }
    parsed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_vnstat_cycle_bytes_sums_days_since_reset_day() {
        let sample = r#"{
            "vnstatversion": "2.12",
            "jsonversion": "2",
            "interfaces": [
                {"name": "lo", "traffic": {"day": [{"date": {"year": 2026, "month": 12, "day": 13}, "rx": 999999999999, "tx": 1}]}},
                {"name": "ens17", "traffic": {"day": [
                    {"date": {"year": 2026, "month": 12, "day": 10}, "rx": 7000000000, "tx": 7000000000},
                    {"date": {"year": 2026, "month": 12, "day": 11}, "rx": 5000000000, "tx": 5000000000},
                    {"date": {"year": 2026, "month": 12, "day": 12}, "rx": 13000000000, "tx": 12490000000},
                    {"date": {"year": 2026, "month": 12, "day": 13}, "rx": 9300000000, "tx": 9330000000}
                ]}}
            ]
        }"#;
        assert_eq!(parse_vnstat_cycle_bytes(sample, 12), Some(44_120_000_000));
        assert_eq!(parse_vnstat_cycle_bytes(sample, 1), Some(68_120_000_000));
        assert_eq!(parse_vnstat_cycle_bytes(r#"{"interfaces":[{"name":"ens17","traffic":{"day":[]}}]}"#, 1), None);
        assert_eq!(parse_vnstat_cycle_bytes("", 1), None);
    }

    #[test]
    fn cycle_start_handles_month_rollover_and_short_months() {
        assert_eq!(cycle_start((2026, 12, 13), 12), (2026, 12, 12));
        assert_eq!(cycle_start((2026, 12, 11), 12), (2026, 11, 12));
        assert_eq!(cycle_start((2027, 1, 5), 12), (2026, 12, 12));
        assert_eq!(cycle_start((2027, 3, 1), 31), (2027, 2, 28));
        assert_eq!(cycle_start((2027, 2, 28), 31), (2027, 2, 28));
        assert_eq!(cycle_start((2028, 2, 29), 30), (2028, 2, 29));
    }
}
