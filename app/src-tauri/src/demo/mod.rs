use crate::metrics::MAX_FINE_HISTORY;
use crate::models::{
    AuditItem, AuditReport, ClientQuota, HistoryBucket, IncidentKind, IncidentStatus,
    IpCareAiRiskItem, IpCareDnsblItem, IpCareFinding, IpCareGeoCrossCheck, IpCareGoogleRadar,
    IpCareHistoryPoint, IpCareNodeState, IpCareReport, LocalShieldStatus, NodeState,
    PersistedNodeStability, StabilityIncident, StabilityReport, StabilityRollupBucket,
    TelemetryPoint, TelemetrySnapshot, XuiStatus,
};
use crate::stability::{report::build_report, HOUR_MS};
use crate::state::CockpitState;
use std::collections::VecDeque;

pub const DEMO_NODE_ID: &str = "demo-la";

pub async fn build_demo_snapshot(
    state: &CockpitState,
    real_shield: LocalShieldStatus,
) -> TelemetrySnapshot {
    let tick = {
        let mut t = state.demo_tick.write().await;
        *t += 1;
        *t
    };

    let phase = tick as f64 * 0.45;
    let rtt = (134.0 + phase.sin() * 7.5 + (phase * 1.7).cos() * 3.2).round();
    let vps_down = (4_200_000.0
        + (phase * 0.8).sin() * 2_400_000.0
        + (phase * 2.1).cos() * 900_000.0)
        .max(240_000.0) as u64;
    let vps_up = (780_000.0 + (phase * 0.6).cos() * 360_000.0).max(65_000.0) as u64;

    let local_down = if real_shield.mihomo_connected {
        real_shield.local_down_bps
    } else {
        (vps_down as f64 * 0.88) as u64
    };
    let local_up = if real_shield.mihomo_connected {
        real_shield.local_up_bps
    } else {
        (vps_up as f64 * 0.86) as u64
    };

    let now_ms = crate::clock::now_ms();
    let seed = move || {
        let mut init = VecDeque::with_capacity(MAX_FINE_HISTORY);
        for i in (1..=36).rev() {
            let p = (36 - i) as f64 * 0.45;
            let d = (3_800_000.0 + (p * 0.8).sin() * 2_200_000.0).max(200_000.0) as u64;
            let u = (700_000.0 + (p * 0.6).cos() * 320_000.0).max(50_000.0) as u64;
            init.push_back(TelemetryPoint {
                ts: now_ms - (i as i64) * 2000,
                rtt_ms: Some((134.0 + p.sin() * 6.5).round()),
                rtt_method: Some("uplink-tcp".to_string()),
                node_state: Some(NodeState::Online),
                vps_down_bps: d,
                vps_up_bps: u,
                xui_connected: Some(true),
                local_down_bps: (d as f64 * 0.9) as u64,
                local_up_bps: (u as f64 * 0.85) as u64,
            });
        }
        init
    };

    let (history_vec, _, _) = {
        let mut store = state.history.write().await;
        store.push_fine_only(
            DEMO_NODE_ID,
            TelemetryPoint {
                ts: now_ms,
                rtt_ms: Some(rtt),
                rtt_method: Some("uplink-tcp".to_string()),
                node_state: Some(NodeState::Online),
                vps_down_bps: vps_down,
                vps_up_bps: vps_up,
                xui_connected: Some(true),
                local_down_bps: local_down,
                local_up_bps: local_up,
            },
            seed,
        )
    };

    let mut shield = real_shield;
    if !shield.mihomo_connected {
        shield.mode = "rule".to_string();
        shield.local_down_bps = local_down;
        shield.local_up_bps = local_up;
        shield.local_up_total = 1_240_000_000;
        shield.local_down_total = 6_820_000_000;
        shield.active_connections = 34;
        shield.proxy_connections = 21;
        shield.direct_connections = 13;
        shield.ipv6_disabled = Some(true);
        shield.tun_enabled = Some(true);
        shield.tun_stack = Some("mixed".to_string());
        shield.fake_ip_enabled = Some(true);
        shield.quic_blocked = Some(true);
        shield.tcp_concurrent = Some(true);
        shield.exit_ipv4 = Some("203.0.113.88".to_string());
        shield.ipv6_leak = Some(false);
        shield.ipv6_status = Some("clean".to_string());
        shield.ipv6_summary = Some("未检测到 IPv6 出站".to_string());
        shield.dns_leak = Some(false);
        shield.dns_summary = Some("Fake-IP 已接管 · 解析器：United States - Cloudflare".to_string());
        shield.matches_vps_ip = Some(true);
    }

    let xui = XuiStatus {
        connected: true,
        error: None,
        cpu_percent: (9.4 + (phase * 0.5).sin() * 3.8).max(2.1),
        mem_used: 412 * 1024 * 1024,
        mem_total: 1024 * 1024 * 1024,
        swap_used: 68 * 1024 * 1024,
        swap_total: 1024 * 1024 * 1024,
        disk_used: 3_480_000_000,
        disk_total: 20_000_000_000,
        uptime_secs: 18 * 86400 + 7 * 3600 + 42 * 60 + tick * 2,
        loads: [0.14, 0.19, 0.16],
        xray_state: "running".to_string(),
        xray_version: "25.3.6".to_string(),
        net_up_bps: vps_up,
        net_down_bps: vps_down,
        net_sent_total: 198_420_000_000,
        net_recv_total: 184_110_000_000,
        tcp_count: 46,
        udp_count: 6,
        panel_transport: "ssh-tunnel".to_string(),
        host_monthly_bytes: None,
    };

    let clients = vec![ClientQuota {
        email: "Shared".to_string(),
        enable: true,
        up_bytes: 35_800_000_000,
        down_bytes: 186_200_000_000,
        total_bytes: 2000 * 1024 * 1024 * 1024,
        reset_day: 25,
        online: true,
        link_checks: Default::default(),
        sub_id: Some("demo7a9f2c8e1b4d".to_string()),
        sub_url: Some("http://203.0.113.88:2096/sub/demo7a9f2c8e1b4d".to_string()),
    }];

    TelemetrySnapshot {
        node_id: DEMO_NODE_ID.to_string(),
        timestamp: now_ms,
        health_score: 98,
        health_status: "demo".to_string(),
        node_state: NodeState::Online,
        rtt_ms: Some(rtt),
        rtt_method: Some("uplink-tcp".to_string()),
        jitter_ms: 3.4,
        packet_loss_pct: 0.0,
        xui,
        clients,
        local_shield: shield,
        history: history_vec,
        subscription: None,
    }
}

pub fn build_demo_history_24h() -> Vec<HistoryBucket> {
    let now_min = (crate::clock::now_ms() / 60_000) * 60_000;
    (0..96)
        .rev()
        .map(|i| {
            let ts = now_min - (i as i64) * 15 * 60_000;
            let p = i as f64 * 0.25;
            let peak = if (12..=28).contains(&i) { 14.0 } else { 0.0 };
            let avg = (133.0 + peak + p.sin() * 4.5).round();
            let p95 = (avg + 8.0 + (p * 1.4).cos().abs() * 6.0).round();
            HistoryBucket {
                ts,
                avg_rtt_ms: Some(avg),
                p95_rtt_ms: Some(p95),
                rtt_method: Some("uplink-tcp".to_string()),
                state: Some(NodeState::Online),
                online_samples: 30,
                degraded_samples: 0,
                offline_samples: 0,
                loss_pct: 0.0,
                avg_local_down_bps: (2_600_000.0 + p.cos().abs() * 3_200_000.0) as u64,
                avg_vps_down_bps: Some((2_900_000.0 + p.cos().abs() * 3_500_000.0) as u64),
                xui_connected: Some(true),
                samples: 30,
            }
        })
        .collect()
}

pub fn build_demo_stability_report(range: &str) -> StabilityReport {
    let now_ms = crate::clock::now_ms();
    let now_hr = now_ms.div_euclid(HOUR_MS) * HOUR_MS;
    let total_hours = match range {
        "24h" => 24,
        "7d" => 7 * 24,
        "30d" => 30 * 24,
        _ => 45 * 24,
    };
    let mut hourly = Vec::with_capacity(total_hours as usize);
    for rev in (0..total_hours).rev() {
        let ts = now_hr - rev * HOUR_MS;
        let phase = rev as f64 * 0.35;
        let avg = (133.0 + phase.sin() * 5.0).round();
        let (online_secs, degraded_secs, offline_secs, outage_count, loss_samples) = if rev == 9 {
            (3180, 0, 420, 1, 14)
        } else if rev == 52 {
            (3360, 240, 0, 0, 4)
        } else if rev == 196 {
            (3120, 0, 480, 1, 16)
        } else {
            (3600, 0, 0, 0, 0)
        };
        let ok = 120_u32.saturating_sub(loss_samples);
        hourly.push(StabilityRollupBucket {
            ts,
            online_secs,
            degraded_secs,
            offline_secs,
            samples: 120,
            rtt_sum_ms: avg * f64::from(ok),
            rtt_count: ok,
            p95_rtt_ms: Some(avg + 11.0),
            loss_samples,
            rtt_method: Some("uplink-tcp".into()),
            outage_count,
        });
    }
    let incidents = vec![
        StabilityIncident {
            id: format!("inc-{}", now_hr - 196 * HOUR_MS),
            kind: IncidentKind::Offline,
            started_at: now_hr - 196 * HOUR_MS + 12 * 60_000,
            ended_at: Some(now_hr - 196 * HOUR_MS + 20 * 60_000),
            duration_ms: 8 * 60_000,
            sleep_excluded_ms: 0,
            status: IncidentStatus::Resolved,
            reason_code: "all_ports_timeout".into(),
            reason_summary: "全端口探测超时".into(),
            failed_probes: 32,
            log_snippets: vec!["[Offline] 全端口探测超时（机房短暂路由维护）".into()],
        },
        StabilityIncident {
            id: format!("inc-{}", now_hr - 52 * HOUR_MS),
            kind: IncidentKind::Degraded,
            started_at: now_hr - 52 * HOUR_MS + 18 * 60_000,
            ended_at: Some(now_hr - 52 * HOUR_MS + 22 * 60_000),
            duration_ms: 4 * 60_000,
            sleep_excluded_ms: 0,
            status: IncidentStatus::Resolved,
            reason_code: "ssh_tunnel_paused".into(),
            reason_summary: "SSH 面板加密隧道断开".into(),
            failed_probes: 8,
            log_snippets: vec!["[Degraded] SSH 面板加密隧道重连中（4m 后自动恢复）".into()],
        },
        StabilityIncident {
            id: format!("inc-{}", now_hr - 9 * HOUR_MS),
            kind: IncidentKind::Offline,
            started_at: now_hr - 9 * HOUR_MS + 24 * 60_000,
            ended_at: Some(now_hr - 9 * HOUR_MS + 31 * 60_000),
            duration_ms: 7 * 60_000,
            sleep_excluded_ms: 0,
            status: IncidentStatus::Resolved,
            reason_code: "tun_fake_syn_blocked".into(),
            reason_summary: "全端口探测超时（已拦截本地 TUN 伪造握手）".into(),
            failed_probes: 28,
            log_snippets: vec![
                "[Offline] 物理直连全端口超时，已拦截本地 TUN 2ms 假握手".into(),
                "[Offline] 面板 HEAD 与 SSH 横幅探测均超时".into(),
            ],
        },
    ];
    let persisted = PersistedNodeStability {
        hourly,
        daily: Vec::new(),
        incidents,
        open_incident: None,
        last_heartbeat_ms: Some(now_ms),
        last_state: Some(NodeState::Online),
    };
    build_report(DEMO_NODE_ID, range, now_ms, Some(&persisted), &[])
}

pub fn build_demo_audit_report() -> AuditReport {
    AuditReport {
        node_id: DEMO_NODE_ID.into(),
        checked_at: crate::clock::now_rfc3339(),
        score: 100,
        fail2ban_banned_total: Some(148),
        fail2ban_banned_current: Some(2),
        items: vec![
            AuditItem {
                key: "qdisc".into(),
                label: "网卡队列 FQ (Fair Queue)".into(),
                passed: Some(true),
                actual: "fq (已持久化)".into(),
                expected: "fq".into(),
                severity: "critical".into(),
            },
            AuditItem {
                key: "bbr".into(),
                label: "TCP 拥塞控制算法".into(),
                passed: Some(true),
                actual: "bbr".into(),
                expected: "bbr".into(),
                severity: "critical".into(),
            },
            AuditItem {
                key: "tfo".into(),
                label: "TCP Fast Open (防 SYN 黑洞)".into(),
                passed: Some(true),
                actual: "0".into(),
                expected: "0 (禁用)".into(),
                severity: "warn".into(),
            },
            AuditItem {
                key: "ecn".into(),
                label: "TCP ECN (防运营商丢包)".into(),
                passed: Some(true),
                actual: "0".into(),
                expected: "0 (禁用)".into(),
                severity: "warn".into(),
            },
            AuditItem {
                key: "keepalive".into(),
                label: "TCP Keepalive 保活周期".into(),
                passed: Some(true),
                actual: "120s".into(),
                expected: "120s".into(),
                severity: "warn".into(),
            },
            AuditItem {
                key: "initcwnd".into(),
                label: "默认路由初始拥塞窗口 (防首 RTT 爆丢)".into(),
                passed: Some(true),
                actual: "默认 (10)".into(),
                expected: "默认或 <= 64".into(),
                severity: "critical".into(),
            },
            AuditItem {
                key: "conntrack_loose".into(),
                label: "Conntrack 乱序宽容 (防 UFW 误丢业务包)".into(),
                passed: Some(true),
                actual: "1 (放行乱序重连)".into(),
                expected: "1".into(),
                severity: "critical".into(),
            },
            AuditItem {
                key: "tcp_reordering".into(),
                label: "TCP 乱序重传阈值".into(),
                passed: Some(true),
                actual: "3".into(),
                expected: "3 (<= 16)".into(),
                severity: "warn".into(),
            },
            AuditItem {
                key: "socket_buf".into(),
                label: "Socket 缓冲上限 (防小内存坍塌)".into(),
                passed: Some(true),
                actual: "16 MB".into(),
                expected: "<= 32 MB (1GB 推荐 16 MB)".into(),
                severity: "warn".into(),
            },
            AuditItem {
                key: "xui".into(),
                label: "3x-ui / Xray 守护进程".into(),
                passed: Some(true),
                actual: "active".into(),
                expected: "active".into(),
                severity: "critical".into(),
            },
            AuditItem {
                key: "reality_pq".into(),
                label: "Reality 抗量子握手两端对齐".into(),
                passed: Some(true),
                actual: "Xray 25.3.6 · 订阅未开启 MLKEM".into(),
                expected: "Xray >= 26.9.8 ⇔ 订阅开启 support-x25519mlkem768".into(),
                severity: "critical".into(),
            },
            AuditItem {
                key: "ufw".into(),
                label: "UFW 最小暴露防火墙".into(),
                passed: Some(true),
                actual: "Status: active".into(),
                expected: "Status: active".into(),
                severity: "critical".into(),
            },
            AuditItem {
                key: "dns".into(),
                label: "DNS 上游可达性 (防握手 2s 卡顿)".into(),
                passed: Some(true),
                actual: "2 个上游均可达".into(),
                expected: "仅保留可达上游 · timeout:1".into(),
                severity: "critical".into(),
            },
            AuditItem {
                key: "swap".into(),
                label: "小内存 Swap 防 OOM 保护".into(),
                passed: Some(true),
                actual: "已启用 (1GB)".into(),
                expected: ">= 1GB Swap".into(),
                severity: "info".into(),
            },
            AuditItem {
                key: "fail2ban".into(),
                label: "Fail2ban SSH 防爆破".into(),
                passed: Some(true),
                actual: "运行中（当前封禁 2 / 累计 148）".into(),
                expected: "sshd jail active".into(),
                severity: "warn".into(),
            },
            AuditItem {
                key: "bt_block".into(),
                label: "Xray 路由防 BT 污染".into(),
                passed: Some(true),
                actual: "已拦截".into(),
                expected: "bittorrent -> blocked".into(),
                severity: "warn".into(),
            },
        ],
        error: None,
    }
}

pub fn build_demo_ip_care_state() -> IpCareNodeState {
    let now = time::OffsetDateTime::now_utc();
    let now_ms = crate::clock::millis(now);
    let report = IpCareReport {
        node_id: DEMO_NODE_ID.into(),
        ip: "203.0.113.88".into(),
        checked_at: crate::clock::rfc3339(now),
        checked_at_ms: now_ms,
        score: 96,
        risk_level: "clean".into(),
        expected_country: Some("US".into()),
        asn: Some("AS174".into()),
        org: Some("Cogent Communications / Residential ISP".into()),
        country_code: Some("US".into()),
        city: Some("Los Angeles".into()),
        asn_type: Some("isp".into()),
        company_type: Some("isp".into()),
        is_dual_isp: Some(true),
        is_datacenter: Some(false),
        is_proxy: Some(false),
        is_vpn: Some(false),
        is_tor: Some(false),
        is_abuser: Some(false),
        ipapi_abuser_score: Some(0.0002),
        abuseipdb_score: Some(0),
        abuseipdb_reports: Some(0),
        ipqs_score: Some(4),
        geo_consistent: true,
        geo_checks: vec![
            IpCareGeoCrossCheck {
                provider: "ipquery.io".into(),
                country_code: Some("US".into()),
                city: Some("Los Angeles".into()),
                asn: Some("AS174".into()),
                org: Some("Cogent Communications".into()),
                ok: true,
            },
            IpCareGeoCrossCheck {
                provider: "ipwho.is".into(),
                country_code: Some("US".into()),
                city: Some("Los Angeles".into()),
                asn: Some("AS174".into()),
                org: Some("Cogent Communications".into()),
                ok: true,
            },
            IpCareGeoCrossCheck {
                provider: "ipinfo.io".into(),
                country_code: Some("US".into()),
                city: Some("Los Angeles".into()),
                asn: Some("AS174".into()),
                org: Some("Cogent Communications".into()),
                ok: true,
            },
        ],
        dnsbl_checked: 5,
        dnsbl_listed: 0,
        dnsbl_items: vec![
            IpCareDnsblItem {
                zone: "b.barracudacentral.org".into(),
                label: "Barracuda".into(),
                listed: false,
                return_code: None,
                error: None,
            },
            IpCareDnsblItem {
                zone: "bl.spamcop.net".into(),
                label: "SpamCop".into(),
                listed: false,
                return_code: None,
                error: None,
            },
            IpCareDnsblItem {
                zone: "dnsbl-1.uceprotect.net".into(),
                label: "UCEPROTECT L1".into(),
                listed: false,
                return_code: None,
                error: None,
            },
            IpCareDnsblItem {
                zone: "dnsbl.dronebl.org".into(),
                label: "DroneBL".into(),
                listed: false,
                return_code: None,
                error: None,
            },
            IpCareDnsblItem {
                zone: "bl.blocklist.de".into(),
                label: "Blocklist.de".into(),
                listed: false,
                return_code: None,
                error: None,
            },
        ],
        google_radar: IpCareGoogleRadar {
            source: "ssh".into(),
            google_jump_gl: Some("US".into()),
            youtube_premium_gl: Some("US".into()),
            youtube_music_gl: Some("US".into()),
            status: "ok".into(),
            summary: "三核区域一致（US / US / US）".into(),
        },
        ai_risks: vec![
            IpCareAiRiskItem {
                key: "chatgpt".into(),
                name: "ChatGPT".into(),
                status: "clean".into(),
                http_code: Some(200),
                region: Some("US".into()),
                detail: "HTTP 200 · trace=US · warp=off".into(),
            },
            IpCareAiRiskItem {
                key: "claude".into(),
                name: "Claude".into(),
                status: "clean".into(),
                http_code: Some(404),
                region: Some("US".into()),
                detail: "API HTTP 404 · trace=US · warp=off".into(),
            },
            IpCareAiRiskItem {
                key: "gemini".into(),
                name: "Gemini".into(),
                status: "clean".into(),
                http_code: Some(200),
                region: None,
                detail: "HTTP 200 · 出口正常可访问".into(),
            },
        ],
        port25_outbound: "blocked".into(),
        findings: vec![IpCareFinding {
            severity: "OK".into(),
            code: "ip_clean".into(),
            title: "IP 纯净度与风控状态良好".into(),
            evidence: "双 ISP=Some(true) · DNSBL 零命中 · Google=ok".into(),
            action: "继续保持独享、关闭定位与防 BT 规则的日常养护习惯".into(),
        }],
        drift_alerts: Vec::new(),
        probe_mode: "ssh+local".into(),
        error: None,
    };

    let day_ms: i64 = 86_400_000;
    let history = [
        (now_ms - 6 * day_ms, 95),
        (now_ms - 5 * day_ms, 95),
        (now_ms - 4 * day_ms, 96),
        (now_ms - 3 * day_ms, 94),
        (now_ms - 2 * day_ms, 96),
        (now_ms - day_ms, 96),
        (now_ms, 96),
    ]
    .into_iter()
    .map(|(ts, score)| IpCareHistoryPoint {
        checked_at_ms: ts,
        checked_at: crate::clock::rfc3339(crate::clock::from_ms(ts).unwrap_or(now)),
        score,
        risk_level: "clean".into(),
        google_status: "ok".into(),
        dnsbl_listed: 0,
        abuseipdb_score: Some(0),
        ipqs_score: Some(4),
        ai_clean_count: 3,
        ai_total_count: 3,
    })
    .collect();

    IpCareNodeState {
        latest: Some(report),
        history,
    }
}
