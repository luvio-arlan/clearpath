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

    let flush_neighbor =
        |list: &mut Vec<NeighborAp>, ch: &mut Option<u32>, band: &mut String, rssi: &mut Option<i32>| {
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
            flush_neighbor(&mut neighbors, &mut pending_ch, &mut pending_band, &mut pending_rssi);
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
                flush_neighbor(&mut neighbors, &mut pending_ch, &mut pending_band, &mut pending_rssi);
            } else if section == Section::None && trimmed.starts_with("en") {
                let candidate = trimmed.trim_end_matches(':');
                if (3..=6).contains(&candidate.len()) && candidate[2..].chars().all(|c| c.is_ascii_digit()) {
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
                    radio.tx_rate_mbps = val.split_whitespace().next().and_then(|n| n.parse::<f64>().ok());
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
    flush_neighbor(&mut neighbors, &mut pending_ch, &mut pending_band, &mut pending_rssi);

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
                            port.eq_ignore_ascii_case("Wi-Fi") || port.eq_ignore_ascii_case("AirPort")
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
    let (services, rank) = parse_macos_service_order(
        "(1) Wi-Fi\n(Hardware Port: Ethernet, Device: en0)\n(2) Office\n(Hardware Port: Wi-Fi, Device: en7)",
    );
    assert_eq!(rank, Some(2));
    assert_eq!(services[1], "Office");
    assert!(parse_macos_airport_output("").0.interface.is_empty());
}

fn parse_ping_times(text: &str) -> Option<[f64; 4]> {
    let mut numbers = text.split('/');
    let mut values = [0.0_f64; 4];
    for value in &mut values {
        *value = numbers
            .next()?
            .parse::<f64>()
            .ok()
            .filter(|v| v.is_finite() && *v >= 0.0)?;
    }
    (numbers.next().is_none() && values[0] <= values[1] && values[1] <= values[2]).then_some(values)
}

pub(crate) fn parse_macos_ping_output(key: &str, label: &str, target: &str, text: &str) -> PingHopStats {
    let mut sent = 0u32;
    let mut received = 0u32;
    let mut timings = None;
    for raw in text.lines() {
        let line = raw.trim();
        if line.contains("packets transmitted") {
            // 摘要缺列、数据倒置或重复回包都不能按丢包计入评分。
            let mut parts = line.split(',').map(str::trim);
            let count =
                |field: Option<&str>, suffix: &str| field?.strip_suffix(suffix)?.trim().parse::<u32>().ok();
            if let (Some(tx), Some(rx)) = (
                count(parts.next(), "packets transmitted"),
                count(parts.next(), "packets received"),
            ) {
                if tx > 0 && rx <= tx {
                    (sent, received) = (tx, rx);
                }
            }
        } else if line.starts_with("round-trip") || line.starts_with("rtt ") {
            if let Some((_, rhs)) = line.split_once('=') {
                timings = rhs.split_whitespace().next().and_then(parse_ping_times);
            }
        }
    }
    let loss_pct = if sent > 0 {
        round1(100.0 * f64::from(sent - received) / f64::from(sent))
    } else {
        0.0 // 未获得完整摘要，调用方丢弃 sent == 0 的样本。
    };
    let [min_ms, avg_ms, max_ms, jitter_ms] = timings
        .filter(|_| received > 0)
        .map(|values| values.map(|value| Some(round1(value))))
        .unwrap_or_default();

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
    let positive = |key: &str| val.get(key)?.as_f64().filter(|value| value.is_finite() && *value > 0.0);
    let dl_mbps = positive("dl_throughput").map(|bps| round1(bps / 1_000_000.0));
    let ul_mbps = positive("ul_throughput").map(|bps| round1(bps / 1_000_000.0));
    let idle_ms = positive("base_rtt").map(round1);
    let rpm_f64 = positive("responsiveness").or_else(|| {
        [positive("dl_responsiveness"), positive("ul_responsiveness")]
            .into_iter()
            .flatten()
            .reduce(f64::min)
    });
    if dl_mbps.is_none() && ul_mbps.is_none() && rpm_f64.is_none() {
        return None;
    }
    let rpm = rpm_f64.map(|r| r.round().max(1.0) as u32);
    let loaded_ms = rpm_f64.filter(|r| *r > 0.0).map(|r| round1(60_000.0 / r)).or_else(|| {
        let arr = val.get("il_h2_req_resp")?.as_array()?;
        let nums: Vec<f64> = arr.iter().filter_map(|x| x.as_f64()).filter(|v| *v > 0.0).collect();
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
        test_endpoint: val.get("test_endpoint").and_then(|v| v.as_str()).map(|s| s.to_string()),
    })
}

pub(crate) fn parse_macos_mtu(text: &str) -> Option<u16> {
    let rest = text.split("Active MTU:").nth(1)?;
    rest.split_whitespace().next()?.parse::<u16>().ok()
}

pub(crate) fn pmtu_probe_finding(iface: &str, active_mtu: u16) -> crate::models::WifiFinding {
    crate::models::WifiFinding {
        severity: "P2".to_string(),
        code: "PMTU_PROBE".to_string(),
        title: "较大的不分片探测未收到回应".to_string(),
        evidence: format!("{iface} MTU {active_mtu} · ICMP 载荷 1372 字节有响应，1400 字节两次均未响应"),
        action: "换目标复测，并检查实际应用的大包传输。仅凭本次结果无法确定路径 MTU，请保留网卡设置".to_string(),
        ai_risk_safe: true,
    }
}
