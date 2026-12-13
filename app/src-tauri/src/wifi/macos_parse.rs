use super::parse::{is_dfs_channel, round1, NeighborAp};
use crate::models::{BufferbloatStats, PingHopStats, WifiRadioInfo};
fn parse_channel_spec(val: &str) -> (Option<u32>, String, Option<u32>) {
    let trimmed = val.trim();
    let ch = trimmed
        .split(|c: char| !c.is_ascii_digit())
        .find(|s| !s.is_empty())
        .and_then(|s| s.parse::<u32>().ok());
    let upper = trimmed.to_ascii_uppercase();
    let band = if upper.contains("6GHZ") {
        "6GHz".to_string()
    } else if upper.contains("5GHZ") || ch.map(|c| c >= 36).unwrap_or(false) {
        "5GHz".to_string()
    } else if upper.contains("2GHZ")
        || upper.contains("2.4GHZ")
        || ch.map(|c| (1..=14).contains(&c)).unwrap_or(false)
    {
        "2.4GHz".to_string()
    } else {
        "unknown".to_string()
    };
    let width = trimmed.split(['(', ')', ',', ' ']).find_map(|tok| {
        let t = tok.trim();
        t.strip_suffix("MHz")
            .or_else(|| t.strip_suffix("MHZ"))
            .and_then(|n| n.trim().parse::<u32>().ok())
    });
    (ch, band, width)
}

fn parse_signal_noise(val: &str) -> (Option<i32>, Option<i32>) {
    let mut parts = val.split('/');
    let rssi = parts
        .next()
        .and_then(|s| s.split_whitespace().next())
        .and_then(|n| n.parse::<i32>().ok());
    let noise = parts
        .next()
        .and_then(|s| s.split_whitespace().next())
        .and_then(|n| n.parse::<i32>().ok());
    (rssi, noise)
}

pub(crate) fn parse_macos_airport_output(text: &str) -> (WifiRadioInfo, Vec<NeighborAp>) {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Section {
        None,
        Current,
        Other,
    }

    let mut radio = WifiRadioInfo {
        interface: String::new(),
        band: "unknown".to_string(),
        ..Default::default()
    };
    let mut neighbors: Vec<NeighborAp> = Vec::new();
    let mut section = Section::None;
    let mut current_locked = false;

    let mut pending_ch: Option<u32> = None;
    let mut pending_band = String::new();
    let mut pending_rssi: Option<i32> = None;

    let flush_neighbor = |list: &mut Vec<NeighborAp>,
                          ch: &mut Option<u32>,
                          band: &mut String,
                          rssi: &mut Option<i32>| {
        if let Some(c) = ch.take() {
            list.push(NeighborAp {
                channel: c,
                band: std::mem::take(band),
                rssi_dbm: rssi.take(),
            });
        } else {
            band.clear();
            *rssi = None;
        }
    };

    for raw in text.lines() {
        let line = raw.trim_end_matches('\r');
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed == "Current Network Information:" {
            flush_neighbor(
                &mut neighbors,
                &mut pending_ch,
                &mut pending_band,
                &mut pending_rssi,
            );
            section = if current_locked {
                Section::None
            } else {
                Section::Current
            };
            continue;
        }
        if trimmed == "Other Local Wi-Fi Networks:" {
            if radio.channel.is_some() || radio.phy_mode.is_some() {
                current_locked = true;
            }
            section = Section::Other;
            continue;
        }
        if trimmed.ends_with(':') && !trimmed.contains(": ") {
            if section == Section::Other {
                flush_neighbor(
                    &mut neighbors,
                    &mut pending_ch,
                    &mut pending_band,
                    &mut pending_rssi,
                );
            } else if section == Section::None && trimmed.starts_with("en") {
                let candidate = trimmed.trim_end_matches(':');
                if (3..=6).contains(&candidate.len())
                    && candidate[2..].chars().all(|c| c.is_ascii_digit())
                {
                    radio.interface = candidate.to_string();
                }
            }
            continue;
        }

        let Some((k, v)) = trimmed.split_once(':') else {
            continue;
        };
        let key = k.trim();
        let val = v.trim();

        match section {
            Section::Current => match key {
                "PHY Mode" => {
                    radio.phy_mode = Some(val.to_string());
                    radio.connected = true;
                }
                "Channel" => {
                    let (ch, band, width) = parse_channel_spec(val);
                    radio.channel = ch;
                    radio.band = band;
                    radio.channel_width_mhz = width;
                    radio.is_dfs = is_dfs_channel(&radio.band, radio.channel);
                    radio.connected = true;
                }
                "Signal / Noise" => {
                    let (rssi, noise) = parse_signal_noise(val);
                    radio.rssi_dbm = rssi;
                    radio.noise_dbm = noise;
                    if let (Some(r), Some(n)) = (rssi, noise) {
                        radio.snr_db = Some(r - n);
                    }
                    radio.connected = true;
                }
                "Transmit Rate" => {
                    radio.tx_rate_mbps = val
                        .split_whitespace()
                        .next()
                        .and_then(|n| n.parse::<f64>().ok());
                }
                "MCS Index" => {
                    radio.mcs_index = val.parse::<u32>().ok();
                }
                "Security" => {
                    radio.security = Some(val.to_string());
                }
                _ => {}
            },
            Section::Other => match key {
                "Channel" => {
                    let (ch, band, _) = parse_channel_spec(val);
                    pending_ch = ch;
                    pending_band = band;
                }
                "Signal / Noise" => {
                    let (rssi, _) = parse_signal_noise(val);
                    pending_rssi = rssi;
                }
                _ => {}
            },
            Section::None => {}
        }
    }
    flush_neighbor(
        &mut neighbors,
        &mut pending_ch,
        &mut pending_band,
        &mut pending_rssi,
    );

    (radio, neighbors)
}

pub(crate) fn parse_macos_service_order(text: &str) -> (Vec<String>, Option<u32>) {
    let mut active_services: Vec<String> = Vec::new();
    let mut rank = None;
    let mut lines = text.lines().peekable();
    while let Some(raw) = lines.next() {
        let line = raw.trim();
        if !line.starts_with('(') {
            continue;
        }
        let Some(end) = line.find(')') else {
            continue;
        };
        let tag = &line[1..end];
        if tag == "*" || !tag.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        let name = line[end + 1..].trim();
        if !name.is_empty() {
            active_services.push(name.to_string());
            if rank.is_none()
                && lines.peek().is_some_and(|s| {
                    s.trim()
                        .strip_prefix("(Hardware Port: ")
                        .and_then(|v| v.split_once(", Device: "))
                        .is_some_and(|(port, _)| {
                            port.eq_ignore_ascii_case("Wi-Fi")
                                || port.eq_ignore_ascii_case("AirPort")
                        })
                })
            {
                rank = u32::try_from(active_services.len()).ok();
            }
        }
    }
    (active_services, rank)
}

#[cfg(test)]
#[test]
fn renamed_wifi_service_uses_its_hardware_port() {
    let (services, rank) = parse_macos_service_order("(1) Wi-Fi\n(Hardware Port: Ethernet, Device: en0)\n(2) Office\n(Hardware Port: Wi-Fi, Device: en7)");
    assert_eq!(rank, Some(2));
    assert_eq!(services[1], "Office");
    assert!(parse_macos_airport_output("").0.interface.is_empty());
}

pub(crate) fn parse_macos_ping_output(
    key: &str,
    label: &str,
    target: &str,
    text: &str,
) -> PingHopStats {
    let mut sent = 0u32;
    let mut received = 0u32;
    let mut loss_pct = 100.0f64;
    let mut min_ms = None;
    let mut avg_ms = None;
    let mut max_ms = None;
    let mut jitter_ms = None;

    for raw in text.lines() {
        let line = raw.trim();
        if line.contains("packets transmitted") {
            let parts: Vec<&str> = line.split(',').collect();
            if let Some(p0) = parts.first() {
                sent = p0
                    .split_whitespace()
                    .next()
                    .and_then(|n| n.parse::<u32>().ok())
                    .unwrap_or(0);
            }
            if let Some(p1) = parts.get(1) {
                received = p1
                    .split_whitespace()
                    .next()
                    .and_then(|n| n.parse::<u32>().ok())
                    .unwrap_or(0);
            }
            if let Some(loss_part) = parts.iter().find(|p| p.contains("packet loss") || p.contains('%')) {
                if let Some(pct) = loss_part
                    .split('%')
                    .next()
                    .and_then(|s| s.split_whitespace().last())
                    .and_then(|n| n.parse::<f64>().ok())
                {
                    loss_pct = round1(pct);
                }
            }
        } else if line.contains("round-trip") || line.contains("rtt ") {
            if let Some((_, rhs)) = line.split_once('=') {
                let nums: Vec<f64> = rhs
                    .split_whitespace()
                    .next()
                    .unwrap_or("")
                    .split('/')
                    .filter_map(|v| v.parse::<f64>().ok())
                    .collect();
                if nums.len() >= 4 {
                    min_ms = Some(round1(nums[0]));
                    avg_ms = Some(round1(nums[1]));
                    max_ms = Some(round1(nums[2]));
                    jitter_ms = Some(round1(nums[3]));
                }
            }
        }
    }

    PingHopStats {
        key: key.to_string(),
        label: label.to_string(),
        target: target.to_string(),
        sent,
        received,
        loss_pct,
        min_ms,
        avg_ms,
        max_ms,
        jitter_ms,
    }
}

pub(crate) fn parse_network_quality_json(text: &str) -> Option<BufferbloatStats> {
    let start = text.find('{')?;
    let end = text.rfind('}')?;
    if end <= start {
        return None;
    }
    let val: serde_json::Value = serde_json::from_str(&text[start..=end]).ok()?;
    let dl_mbps = val
        .get("dl_throughput")
        .and_then(|v| v.as_f64())
        .map(|bps| round1(bps / 1_000_000.0));
    let ul_mbps = val
        .get("ul_throughput")
        .and_then(|v| v.as_f64())
        .map(|bps| round1(bps / 1_000_000.0));
    let idle_ms = val.get("base_rtt").and_then(|v| v.as_f64()).map(round1);

    let rpm_f64 = val
        .get("responsiveness")
        .and_then(|v| v.as_f64())
        .or_else(|| {
            let dl_r = val.get("dl_responsiveness").and_then(|v| v.as_f64());
            let ul_r = val.get("ul_responsiveness").and_then(|v| v.as_f64());
            match (dl_r, ul_r) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (Some(a), None) | (None, Some(a)) => Some(a),
                (None, None) => None,
            }
        });
    let rpm = rpm_f64.map(|r| r.round().max(0.0) as u32);
    let loaded_ms = rpm_f64
        .filter(|r| *r > 0.0)
        .map(|r| round1(60_000.0 / r))
        .or_else(|| {
            let arr = val.get("il_h2_req_resp")?.as_array()?;
            let nums: Vec<f64> = arr.iter().filter_map(|x| x.as_f64()).collect();
            if nums.is_empty() {
                None
            } else {
                Some(round1(nums.iter().sum::<f64>() / nums.len() as f64))
            }
        });
    let grade = rpm.map(|r| {
        if r >= 800 {
            "High".to_string()
        } else if r >= 300 {
            "Medium".to_string()
        } else {
            "Low".to_string()
        }
    });

    Some(BufferbloatStats {
        downlink_mbps: dl_mbps,
        uplink_mbps: ul_mbps,
        idle_latency_ms: idle_ms,
        loaded_latency_ms: loaded_ms,
        rpm,
        responsiveness_grade: grade,
        interface_name: val
            .get("interface_name")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        test_endpoint: val
            .get("test_endpoint")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
    })
}

pub(crate) fn parse_macos_mtu(text: &str) -> Option<u16> {
    let rest = text.split("Active MTU:").nth(1)?;
    rest.split_whitespace().next()?.parse::<u16>().ok()
}

pub(crate) fn pmtu_blackhole_finding(iface: &str, active_mtu: u16) -> crate::models::WifiFinding {
    crate::models::WifiFinding {
        severity: "P0".to_string(),
        code: "PMTU_BLACKHOLE".to_string(),
        title: "当前网络存在 1400B PMTU 黑洞".to_string(),
        evidence: format!("{iface} 网卡 MTU {active_mtu}，1372B 正常但 1400B 不分片全丢"),
        action: format!(
            "新建 Reality/TLS 连接会卡顿约 3 秒；可执行 sudo networksetup -setMTU {iface} 1400 或在系统网络设置将 Wi-Fi 硬件 MTU 改为 1400"
        ),
        ai_risk_safe: true,
    }
}
