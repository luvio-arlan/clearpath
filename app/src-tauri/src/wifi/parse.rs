use crate::models::{BufferbloatStats, ChannelBandCongestion, PingHopStats, WifiFinding, WifiRadioInfo};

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
    // 只展示当前或确实观察到的 DFS 高频信道。缺失扫描数据不代表其他信道空闲。
    let mut ranges = vec![
        (36..=48, "36–48 低频", "36, 40, 44, 48"),
        (52..=64, "52–64 DFS", "52, 56, 60, 64"),
        (149..=165, "149–165 高频", "149, 153, 157, 161, 165"),
    ];
    if (radio.band == "5GHz" && matches!(radio.channel, Some(100..=144)))
        || neighbors
            .iter()
            .any(|ap| ap.band == "5GHz" && (100..=144).contains(&ap.channel))
    {
        ranges.insert(
            2,
            (
                100..=144,
                "100–144 DFS",
                "100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144",
            ),
        );
    }

    let mut blocks = Vec::with_capacity(ranges.len());
    for (range, name, channels) in ranges {
        let mut item = ChannelBandCongestion {
            band_label: name.into(),
            channels: channels.into(),
            is_current: radio.band == "5GHz" && radio.channel.is_some_and(|ch| range.contains(&ch)),
            neighbor_count: 0,
            co_channel_strong: 0,
            recommended: false,
        };
        for ap in neighbors
            .iter()
            .filter(|ap| ap.band == "5GHz" && range.contains(&ap.channel))
        {
            item.neighbor_count += 1;
            if ap.rssi_dbm.is_some_and(|r| r >= -55) {
                item.co_channel_strong += 1;
            }
        }
        blocks.push(item);
    }
    if blocks.iter().all(|b| b.neighbor_count == 0) {
        return (Vec::new(), None);
    }
    // 相同观测结果下优先保留现用信道。邻居数量不能判断设备支持的频宽。
    let mut recommendation = None;
    if let Some(best) = blocks.iter_mut().min_by_key(|b| {
        (
            b.co_channel_strong * 3 + b.neighbor_count,
            !b.is_current,
            b.band_label.contains("DFS"),
        )
    }) {
        best.recommended = true;
        recommendation = Some(best.band_label.clone());
    }
    (blocks, recommendation)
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
        findings.push(WifiFinding {
            severity: "P2".to_string(),
            code: "BAND_24GHZ_FALLBACK".to_string(),
            title: "当前连接 2.4 GHz".to_string(),
            evidence: format!(
                "CH {}{}",
                radio.channel.map(|c| c.to_string()).unwrap_or_else(|| "--".into()),
                radio
                    .tx_rate_mbps
                    .map(|r| format!(" · {r:.0} Mbps"))
                    .unwrap_or_default()
            ),
            action: "远距离使用时可保持当前频段。近距离速度偏低时再比较 5 GHz".to_string(),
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
                action: "靠近路由器后复测，并比较不同位置的信噪比".to_string(),
                ai_risk_safe: true,
            });
        }
    }

    if let Some(gw) = gw_hop {
        if gw.received == 0 || gw.avg_ms.is_none() {
            findings.push(WifiFinding {
                severity: "P2".to_string(),
                code: "GATEWAY_UNVERIFIED".to_string(),
                title: "未测得网关延迟".to_string(),
                evidence: if cn_ok {
                    "外部基准可达，网关未返回有效样本"
                } else {
                    "网关没有返回有效样本"
                }
                .to_string(),
                action: "检查当前连接、本地网络权限及网关的响应策略".to_string(),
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
                    title: "网关响应不稳定或延迟偏高".to_string(),
                    evidence: format!("均值 {avg:.1}ms · 抖动 ±{jitter:.1}ms · 丢包 {:.0}%", gw.loss_pct),
                    action: "与有线连接交替复测，确认异常是否集中在无线链路".to_string(),
                    ai_risk_safe: true,
                });
            }
        }
    }

    if let Some(cur) = congestion.iter().find(|b| b.is_current) {
        if cur.co_channel_strong > 0 || cur.neighbor_count >= 3 {
            // 同一信道组内的主信道可能并不重叠。扫描邻居数也不能代表空口利用率。
            findings.push(WifiFinding {
                severity: "P2".to_string(),
                code: "CHANNEL_NEIGHBORS".to_string(),
                title: format!("{} 检测到 {} 个邻居", cur.band_label, cur.neighbor_count),
                evidence: format!("同组强信号 {} 个，实际干扰程度尚未确认", cur.co_channel_strong),
                action: match recommended_channel.filter(|other| *other != cur.band_label) {
                    Some(other) => format!("若连接卡顿，可在维护时段与 {other} 对比网关延迟和实际吞吐"),
                    None => "若连接卡顿，先比较忙闲时段的网关延迟和实际吞吐".into(),
                },
                ai_risk_safe: true,
            });
        }
    }

    // 频宽与服务顺位取决于环境，不能单独证明链路异常。
    if let Some(rank) = wifi_service_rank {
        if rank > 1 {
            findings.push(WifiFinding {
                severity: "P2".to_string(),
                code: "SERVICE_ORDER".to_string(),
                title: format!("Wi-Fi 服务优先级排第 {} 位", rank),
                evidence: "其他网络服务排在 Wi-Fi 之前".to_string(),
                action: "若有线网络优先是预期行为，请保留现有顺序".to_string(),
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
                        "空闲 {} · 负载 {}{}",
                        bb.idle_latency_ms
                            .map(|v| format!("{v:.0}ms"))
                            .unwrap_or_else(|| "未测得".into()),
                        bb.loaded_latency_ms
                            .map(|v| format!("{v:.0}ms"))
                            .unwrap_or_else(|| "未测得".into()),
                        if via_tun { " · 经 TUN" } else { "" }
                    ),
                    action: if via_tun {
                        "包含隧道往返延迟，请先核对测速路径".to_string()
                    } else {
                        "分别测量上传、下载和空闲时的响应，再判断拥塞位置".to_string()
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
            "检测到无线信号或第一跳异常，请查看下方建议".to_string(),
        )
    } else if bufferbloat_issue {
        (
            "local_bufferbloat".to_string(),
            "满载响应偏低，建议分别复测上行和下行".to_string(),
        )
    } else if let Some(vps_rtt) = vps_rtt_ms {
        let gw_avg = gw_hop.and_then(|h| h.avg_ms);
        if vps_rtt > 240.0 {
            (
                "wan_or_proxy".to_string(),
                format!(
                    "本机无线链路未见明显异常{} · VPS 延迟较高（{:.0}ms）",
                    gw_avg.map(|g| format!("（网关 {g:.1}ms）")).unwrap_or_default(),
                    vps_rtt
                ),
            )
        } else {
            (
                "optimal".to_string(),
                format!(
                    "无线链路已测{} · VPS {:.0}ms",
                    gw_avg.map(|g| format!(" · 网关 {g:.1}ms")).unwrap_or_default(),
                    vps_rtt
                ),
            )
        }
    } else {
        ("optimal".to_string(), "已测项目未发现明显的无线链路异常".to_string())
    };

    if findings.is_empty() {
        findings.push(WifiFinding {
            severity: "OK".to_string(),
            code: "ALL_OPTIMAL".to_string(),
            title: "已测项目未见明显异常".to_string(),
            evidence: format!(
                "{} · CH {}{} · SNR {} dB",
                radio.band,
                radio.channel.map(|c| c.to_string()).unwrap_or_else(|| "--".into()),
                radio
                    .channel_width_mhz
                    .map(|w| format!(" ({w}MHz)"))
                    .unwrap_or_default(),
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
    fn no_scan_is_not_an_empty_channel_and_mid_band_neighbors_are_counted() {
        let wifi = WifiRadioInfo {
            band: "5GHz".into(),
            channel: Some(116),
            ..Default::default()
        };
        let (blocks, rec) = build_5ghz_congestion(&wifi, &[]);
        assert!(blocks.is_empty() && rec.is_none());
        let ap = NeighborAp {
            channel: 116,
            band: "5GHz".into(),
            rssi_dbm: Some(-35),
        };
        let (blocks, rec) = build_5ghz_congestion(&wifi, &[ap]);
        assert!(blocks
            .iter()
            .any(|b| b.is_current && b.neighbor_count == 1 && b.co_channel_strong == 1));
        assert!(!rec.unwrap().contains("MHz"));
    }

    #[test]
    fn neighbor_count_does_not_prove_interference() {
        let radio = WifiRadioInfo {
            channel: Some(36),
            band: "5GHz".into(),
            ..Default::default()
        };
        let neighbor = NeighborAp {
            channel: 48,
            band: "5GHz".into(),
            rssi_dbm: Some(-41),
        };
        let (blocks, rec) = build_5ghz_congestion(&radio, &[neighbor]);
        let (score, source, _, findings) =
            analyze_findings_and_score(&radio, &blocks, rec.as_deref(), None, &[], None, None);
        assert_eq!(score, 100);
        assert_ne!(source, "local_wifi");
        assert!(findings
            .iter()
            .any(|f| f.code == "CHANNEL_NEIGHBORS" && f.severity == "P2"));
    }

    #[test]
    fn incomplete_ping_is_not_loss_and_invalid_times_do_not_score() {
        let parse = |text: &str| parse_macos_ping_output("gateway", "", "", text);
        assert_eq!(parse("2 packets transmitted,").sent, 0);
        assert_eq!(parse("2 packets transmitted, 3 packets received").sent, 0);
        assert_eq!(parse("2 packets transmitted, 1 packets received").loss_pct, 50.0);
        for times in ["1/NaN/3/0", "1/2/3/-1", "1/4/3/1", "1/bad/2/3/4"] {
            let hop = parse(&format!(
                "2 packets transmitted, 2 packets received\nround-trip min/avg/max/stddev = {times} ms"
            ));
            assert!(hop.avg_ms.is_none());
        }
    }

    #[test]
    fn size_probe_prompts_for_validation_without_changing_device_settings() {
        let finding = pmtu_probe_finding("en0", 1500);
        assert_eq!(finding.code, "PMTU_PROBE");
        assert_eq!(finding.severity, "P2");
        assert!(!finding.action.contains("sudo"));
    }

    #[test]
    fn parses_macos_airport_radio_and_neighbors() {
        let (radio, neighbors) = parse_macos_airport_output(SAMPLE_AIRPORT);
        assert!(radio.connected && radio.is_dfs && radio.band == "5GHz");
        assert_eq!(
            (radio.phy_mode.as_deref(), radio.channel, radio.channel_width_mhz),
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
            (cong[0].neighbor_count, cong[1].neighbor_count, cong[2].neighbor_count),
            (1, 0, 2)
        );
        assert!(cong[1].is_current && cong[1].recommended && cong[2].co_channel_strong == 1);
        assert_eq!(rec.as_deref(), Some("52–64 DFS"));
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
    fn incomplete_network_quality_is_not_a_successful_zero_result() {
        for raw in [
            "{}",
            r#"{"error":"not available"}"#,
            r#"{"dl_throughput":-1,"base_rtt":0,"responsiveness":0}"#,
        ] {
            assert!(parse_network_quality_json(raw).is_none());
        }
        let partial =
            parse_network_quality_json(r#"{"dl_responsiveness":0,"ul_responsiveness":450,"ul_throughput":-100}"#)
                .unwrap();
        assert_eq!(partial.rpm, Some(450));
        assert_eq!(partial.uplink_mbps, None);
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
            (bb.rpm, bb.responsiveness_grade.as_deref(), bb.loaded_latency_ms),
            (Some(942), Some("High"), Some(63.7))
        );
    }

    #[test]
    fn weak_signal_matters_but_an_eighty_mhz_channel_is_not_a_fault() {
        let mut radio = WifiRadioInfo {
            interface: "en0".into(),
            connected: true,
            band: "5GHz".into(),
            channel: Some(36),
            phy_mode: Some("802.11ax".into()),
            channel_width_mhz: Some(80),
            rssi_dbm: Some(-50),
            snr_db: Some(40),
            ..Default::default()
        };
        let evaluate = |r: &WifiRadioInfo| analyze_findings_and_score(r, &[], None, Some(2), &[], None, None);
        let (healthy, _, _, findings) = evaluate(&radio);
        assert_eq!(healthy, 100);
        assert!(!findings.iter().any(|f| f.code == "WIDTH_80_CAP"));
        radio.snr_db = Some(11);
        let (weak, kind, _, findings) = evaluate(&radio);
        assert!(weak < healthy);
        assert_eq!(kind, "local_wifi");
        assert!(findings.iter().any(|f| f.code == "WEAK_SNR"));
    }

    #[test]
    fn frequency_and_service_order_alone_do_not_indicate_a_fault() {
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
        let (score, src, _, findings) =
            analyze_findings_and_score(&radio, &[], Some("52–64 DFS"), Some(2), &[], None, Some(135.0));
        assert_eq!(score, 100);
        assert_ne!(src, "local_wifi");
        assert!(findings
            .iter()
            .any(|f| f.severity == "P2" && f.code == "BAND_24GHZ_FALLBACK"));
        assert!(findings.iter().any(|f| f.severity == "P2" && f.code == "SERVICE_ORDER"));
        assert_eq!(
            crate::wifi::macos_parse::parse_macos_mtu("Active MTU: 1500 (Current Setting: 1500)\n"),
            Some(1500)
        );
        let dup = crate::wifi::macos_parse::parse_macos_ping_output(
            "gw",
            "网关",
            "192.168.1.1",
            "10 packets transmitted, 10 packets received, +1 duplicates, 0.0% packet loss\nround-trip min/avg/max/stddev = 1.1/2.0/3.5/0.6 ms\n",
        );
        assert_eq!((dup.received, dup.loss_pct), (10, 0.0));
    }
}
