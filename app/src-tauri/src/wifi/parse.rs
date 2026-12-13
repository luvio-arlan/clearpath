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

#[cfg(any(target_os = "macos", test))]
pub(crate) use super::macos_parse::*;
#[cfg(windows)]
pub(crate) use super::windows_parse::*;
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
                radio
                    .channel
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| "--".into()),
                radio
                    .tx_rate_mbps
                    .map(|r| format!(" · {r:.0} Mbps"))
                    .unwrap_or_default()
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
            findings.push(WifiFinding {
                severity: "P2".to_string(),
                code: "LAN_PRIVACY_BLOCKED".to_string(),
                title: "局域网网关探测受系统权限限制".to_string(),
                evidence: format!("外网正常，系统拦截了对 {} 的直连", gw.target),
                action: if cfg!(windows) {
                    "检查 Windows 防火墙与路由器局域网 ICMP 设置"
                } else {
                    "在「系统设置 → 隐私与安全性 → 本地网络」允许本应用即可恢复网关测速"
                }
                .to_string(),
                ai_risk_safe: true,
            });
        } else {
            let jitter = gw.jitter_ms.unwrap_or(0.0);
            let avg = gw.avg_ms.unwrap_or(0.0);
            if gw.loss_pct > 0.0 || avg > 15.0 || jitter > 8.0 {
                score -= if gw.loss_pct > 5.0 || jitter > 20.0 {
                    28
                } else {
                    16
                };
                local_wifi_issue = true;
                findings.push(WifiFinding {
                    severity: if gw.loss_pct > 0.0 || jitter > 15.0 {
                        "P0"
                    } else {
                        "P1"
                    }
                    .to_string(),
                    code: "GW_HIGH_JITTER".to_string(),
                    title: "路由器第一跳抖动偏高".to_string(),
                    evidence: format!(
                        "均值 {avg:.1}ms · 抖动 ±{jitter:.1}ms · 丢包 {:.0}%",
                        gw.loss_pct
                    ),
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
                    format!(
                        "含 {} 个近距离强信号源（疑为光猫或副路由）",
                        cur.co_channel_strong
                    )
                } else {
                    format!("当前块 {} 个邻居竞争空口", cur.neighbor_count)
                },
                action: format!(
                    "建议切至 {} 并开启 OFDMA（不影响出口）",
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
                radio
                    .tx_rate_mbps
                    .map(|r| format!("{r:.0} Mbps"))
                    .unwrap_or_else(|| "--".into())
            ),
            action: format!(
                "路由器改 {} + 开启 OFDMA 释放千兆速度",
                recommended_channel.unwrap_or("52 DFS")
            ),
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
                    .map(|i| {
                        ["utun", "wintun", "mihomo", "clash"]
                            .iter()
                            .any(|prefix| i.to_lowercase().contains(prefix))
                    })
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
            "存在本机 Wi-Fi 物理层优化空间，优先处理下方建议（不影响出口）".to_string(),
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
                    gw_avg
                        .map(|g| format!("（网关 {g:.1}ms）"))
                        .unwrap_or_default(),
                    vps_rtt
                ),
            )
        } else {
            (
                "optimal".to_string(),
                format!(
                    "全链路状态极佳{} · 跨洋 VPS {:.0}ms",
                    gw_avg
                        .map(|g| format!(" · 网关 {g:.1}ms"))
                        .unwrap_or_default(),
                    vps_rtt
                ),
            )
        }
    } else {
        (
            "optimal".to_string(),
            "本机 Wi-Fi 与代理通道状态良好（出口不受影响）".to_string(),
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
                radio
                    .channel
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| "--".into()),
                radio
                    .channel_width_mhz
                    .map(|w| format!(" ({w}MHz)"))
                    .unwrap_or_default(),
                radio
                    .snr_db
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| "--".into())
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
        assert_eq!(
            (
                radio.phy_mode.as_deref(),
                radio.channel,
                radio.channel_width_mhz
            ),
            (Some("802.11ax"), Some(52), Some(160))
        );
        assert_eq!(
            (radio.rssi_dbm, radio.noise_dbm, radio.snr_db),
            (Some(-34), Some(-97), Some(63))
        );
        assert_eq!(
            (radio.tx_rate_mbps, radio.mcs_index, neighbors.len()),
            (Some(1921.0), Some(9), 3)
        );
        let (cong, rec) = build_5ghz_congestion(&radio, &neighbors);
        assert_eq!(
            (
                cong[0].neighbor_count,
                cong[1].neighbor_count,
                cong[2].neighbor_count
            ),
            (1, 0, 2)
        );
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
        assert_eq!(
            (hop.min_ms, hop.avg_ms, hop.max_ms, hop.jitter_ms),
            (Some(1.4), Some(2.4), Some(4.1), Some(0.6))
        );
    }

    #[test]
    fn parses_network_quality_json_metrics() {
        let raw = r#"{"base_rtt":14.25,"dl_throughput":854200000,"ul_throughput":142500000,"responsiveness":942.4,"interface_name":"en0","test_endpoint":"uslax1-edge.aaplimg.com"}"#;
        let bb = parse_network_quality_json(raw).expect("should parse");
        assert_eq!(
            (bb.downlink_mbps, bb.uplink_mbps, bb.idle_latency_ms),
            (Some(854.2), Some(142.5), Some(14.3))
        );
        assert_eq!(
            (
                bb.rpm,
                bb.responsiveness_grade.as_deref(),
                bb.loaded_latency_ms
            ),
            (Some(942), Some("High"), Some(63.7))
        );
    }

    #[test]
    fn flags_24ghz_fallback_as_p0_local_wifi_bottleneck() {
        let radio = WifiRadioInfo {
            interface: "en0".into(),
            connected: true,
            phy_mode: Some("802.11n".into()),
            band: "2.4GHz".into(),
            channel: Some(11),
            channel_width_mhz: Some(20),
            is_dfs: false,
            rssi_dbm: Some(-52),
            noise_dbm: Some(-90),
            snr_db: Some(38),
            tx_rate_mbps: Some(144.0),
            mcs_index: Some(7),
            security: None,
            ..Default::default()
        };
        let (score, src, _, findings) = analyze_findings_and_score(
            &radio,
            &[],
            Some("52 (DFS · 160MHz)"),
            Some(2),
            &[],
            None,
            Some(135.0),
        );
        assert!(score < 70 && src == "local_wifi");
        assert!(findings
            .iter()
            .any(|f| f.severity == "P0" && f.code == "BAND_24GHZ_FALLBACK"));
        assert!(findings
            .iter()
            .any(|f| f.severity == "P2" && f.code == "SERVICE_ORDER"));
        assert_eq!(crate::wifi::macos_parse::parse_macos_mtu("Active MTU: 1500 (Current Setting: 1500)\n"), Some(1500));
        let pmtu = crate::wifi::macos_parse::pmtu_blackhole_finding("en0", 1500);
        assert_eq!((pmtu.severity.as_str(), pmtu.code.as_str()), ("P0", "PMTU_BLACKHOLE"));
        let dup = crate::wifi::macos_parse::parse_macos_ping_output(
            "gw",
            "网关",
            "192.168.1.1",
            "10 packets transmitted, 10 packets received, +1 duplicates, 0.0% packet loss\nround-trip min/avg/max/stddev = 1.1/2.0/3.5/0.6 ms\n",
        );
        assert_eq!((dup.received, dup.loss_pct), (10, 0.0));
    }
}
