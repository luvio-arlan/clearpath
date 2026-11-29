//! Pure parsers, 5GHz channel congestion analyzer, P0/P1/P2 finding engine, and local-vs-VPS attribution.

use crate::models::{
    BufferbloatStats, ChannelBandCongestion, PingHopStats, WifiFinding, WifiRadioInfo,
};

#[derive(Debug, Clone)]
pub(crate) struct NeighborAp {
    pub channel: u32,
    pub band: String,
    pub rssi_dbm: Option<i32>,
}

pub(crate) fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

pub(crate) fn is_dfs_channel(band: &str, channel: Option<u32>) -> bool {
    band == "5GHz" && matches!(channel, Some(52..=144))
}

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
        interface: "en0".to_string(),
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
            flush_neighbor(&mut neighbors, &mut pending_ch, &mut pending_band, &mut pending_rssi);
            section = if current_locked { Section::None } else { Section::Current };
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
                if candidate.len() <= 6 && candidate[2..].chars().all(|c| c.is_ascii_digit()) {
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
    flush_neighbor(&mut neighbors, &mut pending_ch, &mut pending_band, &mut pending_rssi);

    (radio, neighbors)
}

pub(crate) fn parse_macos_service_order(text: &str) -> (Vec<String>, Option<u32>) {
    let mut active_services: Vec<String> = Vec::new();
    for raw in text.lines() {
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
        }
    }
    let rank = active_services
        .iter()
        .position(|s| s.eq_ignore_ascii_case("Wi-Fi") || s.eq_ignore_ascii_case("WiFi"))
        .map(|i| (i + 1) as u32);
    (active_services, rank)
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
            if let Some(p2) = parts.get(2) {
                if let Some(pct) = p2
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

pub(crate) fn build_5ghz_congestion(
    radio: &WifiRadioInfo,
    neighbors: &[NeighborAp],
) -> (Vec<ChannelBandCongestion>, Option<String>) {
    let mut blocks = vec![
        ChannelBandCongestion {
            band_label: "36–48 低频".to_string(),
            channels: "36, 40, 44, 48".to_string(),
            neighbor_count: 0,
            co_channel_strong: 0,
            is_current: radio.band == "5GHz" && matches!(radio.channel, Some(36..=48)),
            recommended: false,
        },
        ChannelBandCongestion {
            band_label: "52–64 DFS".to_string(),
            channels: "52, 56, 60, 64".to_string(),
            neighbor_count: 0,
            co_channel_strong: 0,
            is_current: radio.band == "5GHz" && matches!(radio.channel, Some(52..=64)),
            recommended: false,
        },
        ChannelBandCongestion {
            band_label: "149–161 高频".to_string(),
            channels: "149, 153, 157, 161".to_string(),
            neighbor_count: 0,
            co_channel_strong: 0,
            is_current: radio.band == "5GHz" && matches!(radio.channel, Some(149..=165)),
            recommended: false,
        },
    ];

    for ap in neighbors {
        if ap.band != "5GHz" {
            continue;
        }
        let idx = match ap.channel {
            36..=48 => 0,
            52..=64 => 1,
            149..=165 => 2,
            _ => continue,
        };
        blocks[idx].neighbor_count += 1;
        if ap.rssi_dbm.map(|r| r >= -55).unwrap_or(false) {
            blocks[idx].co_channel_strong += 1;
        }
    }

    let strong_signal = radio.rssi_dbm.map(|r| r >= -58).unwrap_or(false)
        && radio.snr_db.map(|s| s >= 35).unwrap_or(true);
    let wifi6_plus = radio
        .phy_mode
        .as_deref()
        .map(|p| p.contains("ax") || p.contains("be"))
        .unwrap_or(false);

    let best_idx = if strong_signal && wifi6_plus && blocks[1].neighbor_count == 0 {
        1
    } else {
        blocks
            .iter()
            .enumerate()
            .min_by_key(|(idx, b)| {
                let dfs_tie = if *idx == 1 && !strong_signal { 1 } else { 0 };
                (b.co_channel_strong * 3 + b.neighbor_count, dfs_tie)
            })
            .map(|(i, _)| i)
            .unwrap_or(1)
    };
    blocks[best_idx].recommended = true;

    let rec_str = match best_idx {
        1 if strong_signal && wifi6_plus => Some("52 (DFS · 160MHz)".to_string()),
        1 => Some("52 (DFS · 80MHz)".to_string()),
        0 => Some("36 (非 DFS · 80MHz)".to_string()),
        _ => Some("149 (非 DFS · 80MHz)".to_string()),
    };

    (blocks, rec_str)
}

pub(crate) fn analyze_findings_and_score(
    radio: &WifiRadioInfo,
    congestion: &[ChannelBandCongestion],
    recommended_channel: Option<&str>,
    wifi_service_rank: Option<u32>,
    hops: &[PingHopStats],
    bufferbloat: Option<&BufferbloatStats>,
    vps_rtt_ms: Option<f64>,
) -> (u32, String, String, Vec<WifiFinding>) {
    let mut findings: Vec<WifiFinding> = Vec::new();
    let mut score: i32 = 100;
    let mut local_wifi_issue = false;
    let mut bufferbloat_issue = false;

    let gw_hop = hops.iter().find(|h| h.key == "gateway");
    let cn_ok = hops
        .iter()
        .find(|h| h.key == "cn_dns")
        .map(|h| h.received > 0)
        .unwrap_or(false);

    if radio.connected && radio.band == "2.4GHz" {
        score -= 35;
        local_wifi_issue = true;
        findings.push(WifiFinding {
            severity: "P0".to_string(),
            code: "BAND_24GHZ_FALLBACK".to_string(),
            title: "已回落至 2.4GHz 频段".to_string(),
            evidence: format!(
                "CH {}{}",
                radio.channel.map(|c| c.to_string()).unwrap_or_else(|| "--".into()),
                radio.tx_rate_mbps.map(|r| format!(" · {r:.0} Mbps")).unwrap_or_default()
            ),
            action: "点击右侧拉回 5GHz，或在路由器关闭双频合一".to_string(),
            ai_risk_safe: true,
        });
    }

    if let Some(snr) = radio.snr_db {
        if snr < 22 {
            score -= 22;
            local_wifi_issue = true;
            findings.push(WifiFinding {
                severity: "P0".to_string(),
                code: "WEAK_SNR".to_string(),
                title: "信号信噪比偏低".to_string(),
                evidence: format!("SNR {snr} dB"),
                action: "靠近路由器并将 5GHz 锁定 80MHz".to_string(),
                ai_risk_safe: true,
            });
        }
    }

    if let Some(gw) = gw_hop {
        if gw.received == 0 && cn_ok {
            // Internet works via router, so LAN probe was blocked by macOS Local Network privacy
            findings.push(WifiFinding {
                severity: "P2".to_string(),
                code: "LAN_PRIVACY_BLOCKED".to_string(),
                title: "局域网网关探测受系统权限限制".to_string(),
                evidence: format!("外网正常，系统拦截了对 {} 的直连", gw.target),
                action: "在「系统设置 → 隐私与安全性 → 本地网络」允许本应用即可恢复网关测速".to_string(),
                ai_risk_safe: true,
            });
        } else {
            let jitter = gw.jitter_ms.unwrap_or(0.0);
            let avg = gw.avg_ms.unwrap_or(0.0);
            if gw.loss_pct > 0.0 || avg > 15.0 || jitter > 8.0 {
                score -= if gw.loss_pct > 5.0 || jitter > 20.0 { 28 } else { 16 };
                local_wifi_issue = true;
                findings.push(WifiFinding {
                    severity: if gw.loss_pct > 0.0 || jitter > 15.0 { "P0" } else { "P1" }.to_string(),
                    code: "GW_HIGH_JITTER".to_string(),
                    title: "路由器第一跳抖动偏高".to_string(),
                    evidence: format!("均值 {avg:.1}ms · 抖动 ±{jitter:.1}ms · 丢包 {:.0}%", gw.loss_pct),
                    action: "切干净 5GHz 信道、开 OFDMA，关闭光猫自带 Wi-Fi".to_string(),
                    ai_risk_safe: true,
                });
            }
        }
    }

    if let Some(cur) = congestion.iter().find(|b| b.is_current) {
        if cur.co_channel_strong > 0 || cur.neighbor_count >= 3 {
            score -= if cur.co_channel_strong > 0 { 14 } else { 10 };
            local_wifi_issue = true;
            findings.push(WifiFinding {
                severity: "P1".to_string(),
                code: "CO_CHANNEL_CONGESTION".to_string(),
                title: format!(
                    "{} 有同频干扰（{} 邻居）",
                    cur.band_label, cur.neighbor_count
                ),
                evidence: if cur.co_channel_strong > 0 {
                    format!("含 {} 个近距离强信号源（疑为光猫或副路由）", cur.co_channel_strong)
                } else {
                    format!("当前块 {} 个邻居竞争空口", cur.neighbor_count)
                },
                action: format!(
                    "建议切至 {} 并开启 OFDMA（零 AI 风控）",
                    recommended_channel.unwrap_or("干净信道")
                ),
                ai_risk_safe: true,
            });
        }
    }

    let strong_close = radio.rssi_dbm.map(|r| r >= -55).unwrap_or(false);
    let wifi6_plus = radio
        .phy_mode
        .as_deref()
        .map(|p| p.contains("ax") || p.contains("be"))
        .unwrap_or(false);
    if radio.band == "5GHz"
        && strong_close
        && wifi6_plus
        && matches!(radio.channel_width_mhz, Some(w) if w <= 80)
    {
        score -= 8;
        findings.push(WifiFinding {
            severity: "P1".to_string(),
            code: "WIDTH_80_CAP".to_string(),
            title: "近距离未释放 160MHz 频宽".to_string(),
            evidence: format!(
                "{}MHz · 协商 {}",
                radio.channel_width_mhz.unwrap_or(80),
                radio.tx_rate_mbps.map(|r| format!("{r:.0} Mbps")).unwrap_or_else(|| "--".into())
            ),
            action: format!("路由器改 {} + 开启 OFDMA 释放千兆速度", recommended_channel.unwrap_or("52 DFS")),
            ai_risk_safe: true,
        });
    }

    if let Some(rank) = wifi_service_rank {
        if rank > 1 {
            score -= 6;
            findings.push(WifiFinding {
                severity: "P2".to_string(),
                code: "SERVICE_ORDER".to_string(),
                title: format!("Wi-Fi 服务优先级排第 {} 位", rank),
                evidence: "被其他网卡排在前面".to_string(),
                action: "点击「一键置顶」立即生效，不影响 TUN".to_string(),
                ai_risk_safe: true,
            });
        }
    }

    if let Some(bb) = bufferbloat {
        if let Some(rpm) = bb.rpm {
            if rpm < 300 {
                let via_tun = bb
                    .interface_name
                    .as_deref()
                    .map(|i| i.starts_with("utun"))
                    .unwrap_or(false);
                score -= if via_tun { 6 } else { 12 };
                bufferbloat_issue = !via_tun;
                findings.push(WifiFinding {
                    severity: if via_tun { "P2" } else { "P1" }.to_string(),
                    code: "BUFFERBLOAT_LOW_RPM".to_string(),
                    title: format!("满载响应偏低（{} RPM）", rpm),
                    evidence: format!(
                        "{:.0}ms → {:.0}ms{}",
                        bb.idle_latency_ms.unwrap_or(0.0),
                        bb.loaded_latency_ms.unwrap_or(0.0),
                        if via_tun { " · 经 TUN 跨洋" } else { "" }
                    ),
                    action: if via_tun {
                        "含跨洋往返延迟，确认路由器关闭低端软 QoS 并开 OFDMA".to_string()
                    } else {
                        "关闭低端软 QoS，或在高阶路由启用 SQM CAKE".to_string()
                    },
                    ai_risk_safe: true,
                });
            }
        }
    }

    let final_score = score.clamp(0, 100) as u32;
    let (attribution_source, attribution) = if local_wifi_issue {
        (
            "local_wifi".to_string(),
            "存在本机 Wi-Fi 物理层优化空间，优先处理下方建议（零 AI 风控影响）".to_string(),
        )
    } else if bufferbloat_issue {
        (
            "local_bufferbloat".to_string(),
            "空载射频正常，满载存在缓冲膨胀，建议优化路由器 QoS / OFDMA".to_string(),
        )
    } else if let Some(vps_rtt) = vps_rtt_ms {
        let gw_avg = gw_hop.and_then(|h| h.avg_ms);
        if vps_rtt > 240.0 {
            (
                "wan_or_proxy".to_string(),
                format!(
                    "本机 Wi-Fi 正常{} · 当前延迟主要来自跨洋 VPS（{:.0}ms）",
                    gw_avg.map(|g| format!("（网关 {g:.1}ms）")).unwrap_or_default(),
                    vps_rtt
                ),
            )
        } else {
            (
                "optimal".to_string(),
                format!(
                    "全链路状态极佳{} · 跨洋 VPS {:.0}ms",
                    gw_avg.map(|g| format!(" · 网关 {g:.1}ms")).unwrap_or_default(),
                    vps_rtt
                ),
            )
        }
    } else {
        (
            "optimal".to_string(),
            "本机 Wi-Fi 与代理通道状态良好（AI 风控零冲突）".to_string(),
        )
    };

    if findings.is_empty() {
        findings.push(WifiFinding {
            severity: "OK".to_string(),
            code: "ALL_OPTIMAL".to_string(),
            title: "本机 Wi-Fi 状态极佳".to_string(),
            evidence: format!(
                "{} · CH {}{} · SNR {} dB",
                radio.band,
                radio.channel.map(|c| c.to_string()).unwrap_or_else(|| "--".into()),
                radio.channel_width_mhz.map(|w| format!(" ({w}MHz)")).unwrap_or_default(),
                radio.snr_db.map(|s| s.to_string()).unwrap_or_else(|| "--".into())
            ),
            action: "无需改动，保持当前配置即可".to_string(),
            ai_risk_safe: true,
        });
    }

    (final_score, attribution_source, attribution, findings)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_AIRPORT: &str = "\
          Current Network Information:\r\n\
            <redacted>:\r\n\
              PHY Mode: 802.11ax\r\n\
              Channel: 52 (5GHz, 160MHz)\r\n\
              Security: WPA2 Personal\r\n\
              Signal / Noise: -34 dBm / -97 dBm\r\n\
              Transmit Rate: 1921\r\n\
              MCS Index: 9\r\n\
          Other Local Wi-Fi Networks:\r\n\
            <redacted>:\r\n\
              Channel: 149 (5GHz, 80MHz)\r\n\
              Signal / Noise: -42 dBm / -95 dBm\r\n\
            <redacted>:\r\n\
              Channel: 157 (5GHz, 80MHz)\r\n\
            <redacted>:\r\n\
              Channel: 36 (5GHz, 80MHz)\r\n\
          Current Network Information:\r\n\
              Network Type: Infrastructure\r\n";

    #[test]
    fn parses_macos_airport_radio_and_neighbors() {
        let (radio, neighbors) = parse_macos_airport_output(SAMPLE_AIRPORT);
        assert!(radio.connected && radio.is_dfs && radio.band == "5GHz");
        assert_eq!((radio.phy_mode.as_deref(), radio.channel, radio.channel_width_mhz), (Some("802.11ax"), Some(52), Some(160)));
        assert_eq!((radio.rssi_dbm, radio.noise_dbm, radio.snr_db), (Some(-34), Some(-97), Some(63)));
        assert_eq!((radio.tx_rate_mbps, radio.mcs_index, neighbors.len()), (Some(1921.0), Some(9), 3));
        let (cong, rec) = build_5ghz_congestion(&radio, &neighbors);
        assert_eq!((cong[0].neighbor_count, cong[1].neighbor_count, cong[2].neighbor_count), (1, 0, 2));
        assert!(cong[1].is_current && cong[1].recommended && cong[2].co_channel_strong == 1);
        assert_eq!(rec.as_deref(), Some("52 (DFS · 160MHz)"));
    }

    #[test]
    fn parses_macos_service_order_ignoring_disabled() {
        let raw = "(*) Disabled VPN\n(1) Thunderbolt Bridge\n(Hardware Port: Thunderbolt Bridge, Device: bridge0)\n(2) Wi-Fi\n(Hardware Port: Wi-Fi, Device: en0)\n";
        let (svcs, rank) = parse_macos_service_order(raw);
        assert_eq!(svcs, vec!["Thunderbolt Bridge", "Wi-Fi"]);
        assert_eq!(rank, Some(2));
    }

    #[test]
    fn parses_macos_ping_summary() {
        let raw = "15 packets transmitted, 15 packets received, 0.0% packet loss\nround-trip min/avg/max/stddev = 1.412/2.356/4.120/0.642 ms\n";
        let hop = parse_macos_ping_output("gateway", "路由器网关", "192.168.0.1", raw);
        assert_eq!((hop.sent, hop.received, hop.loss_pct), (15, 15, 0.0));
        assert_eq!((hop.min_ms, hop.avg_ms, hop.max_ms, hop.jitter_ms), (Some(1.4), Some(2.4), Some(4.1), Some(0.6)));
    }

    #[test]
    fn parses_network_quality_json_metrics() {
        let raw = r#"{"base_rtt":14.25,"dl_throughput":854200000,"ul_throughput":142500000,"responsiveness":942.4,"interface_name":"en0","test_endpoint":"uslax1-edge.aaplimg.com"}"#;
        let bb = parse_network_quality_json(raw).expect("should parse");
        assert_eq!((bb.downlink_mbps, bb.uplink_mbps, bb.idle_latency_ms), (Some(854.2), Some(142.5), Some(14.3)));
        assert_eq!((bb.rpm, bb.responsiveness_grade.as_deref(), bb.loaded_latency_ms), (Some(942), Some("High"), Some(63.7)));
    }

    #[test]
    fn flags_24ghz_fallback_as_p0_local_wifi_bottleneck() {
        let radio = WifiRadioInfo {
            interface: "en0".into(), connected: true, phy_mode: Some("802.11n".into()),
            band: "2.4GHz".into(), channel: Some(11), channel_width_mhz: Some(20),
            is_dfs: false, rssi_dbm: Some(-52), noise_dbm: Some(-90), snr_db: Some(38),
            tx_rate_mbps: Some(144.0), mcs_index: Some(7), security: None,
        };
        let (score, src, _, findings) = analyze_findings_and_score(&radio, &[], Some("52 (DFS · 160MHz)"), Some(2), &[], None, Some(135.0));
        assert!(score < 70 && src == "local_wifi");
        assert!(findings.iter().any(|f| f.severity == "P0" && f.code == "BAND_24GHZ_FALLBACK"));
        assert!(findings.iter().any(|f| f.severity == "P2" && f.code == "SERVICE_ORDER"));
    }
}
