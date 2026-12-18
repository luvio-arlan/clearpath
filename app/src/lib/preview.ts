import {
  DEMO_NODE_ID,
  type AiProbeResult,
  type AuditReport,
  type CarrierQualitySnapshot,
  type HistoryBucket,
  type IpCareNodeState,
  type LeakCheckResult,
  type LocalWifiReport,
  type NodeConfig,
  type StabilityCurvePoint,
  type StabilityIncident,
  type StabilityRange,
  type StabilityReport,
  type StabilitySlot,
  type TelemetrySnapshot,
} from "../types/telemetry.ts";
import type { ExitProfileSnapshot, ProxyCatalog, ProxyNode } from "../types/engine.ts";
import type { SubscriptionLive } from "../types/subscription.ts";

export const DEMO_NODE: NodeConfig = {
  id: DEMO_NODE_ID,
  name: "🇺🇸 Los Angeles · Dual ISP",
  flag: "🇺🇸",
  city: "Los Angeles",
  ispTag: "Dual ISP 9929",
  host: "203.0.113.88",
  vlessPort: 443,
  panelUrl: "http://203.0.113.88:2053/demo",
  panelUsername: "admin",
  subUrl: "http://203.0.113.88:2096/sub/demo7a9f2c8e1b4d",
  mihomoSubUrl: "http://203.0.113.88:2096/mihomo/demo7a9f2c8e1b4d",
  sshPort: 22,
  sshUser: "root",
  realityTarget: "www.cisco.com",
  monthlyTotalGb: 2000,
  resetDay: 25,
  createdAt: new Date().toISOString(),
  source: "demo",
};

export function buildBrowserPreviewData() {
  const now = Date.now();
  const sampleAt = (idx: number) => {
    const p = idx * 0.42;
    const vpsDown = Math.round(5_800_000 + Math.sin(p * 0.75) * 3_100_000 + Math.cos(p * 1.9) * 1_100_000);
    const vpsUp = Math.round(980_000 + Math.cos(p * 0.65) * 420_000);
    return {
      ts: now - (41 - idx) * 2000,
      rttMs: Math.round(132 + Math.sin(p) * 6 + Math.cos(p * 1.8) * 2.5),
      rttMethod: "uplink-tcp" as const,
      nodeState: "online" as const,
      vpsDownBps: Math.max(400_000, vpsDown),
      vpsUpBps: Math.max(90_000, vpsUp),
      xuiConnected: true,
      localDownBps: Math.max(360_000, Math.round(vpsDown * 0.92)),
      localUpBps: Math.max(80_000, Math.round(vpsUp * 0.88)),
    };
  };
  const history = Array.from({ length: 42 }, (_, idx) => sampleAt(idx));
  const last = sampleAt(41);
  const snapshot: TelemetrySnapshot = {
    nodeId: DEMO_NODE_ID,
    timestamp: now,
    healthScore: 99,
    healthStatus: "optimal",
    nodeState: "online",
    rttMs: last.rttMs,
    jitterMs: 2.8,
    packetLossPct: 0,
    xui: {
      connected: true,
      error: null,
      cpuPercent: 8.4,
      memUsed: 406 * 1024 * 1024,
      memTotal: 1024 * 1024 * 1024,
      swapUsed: 64 * 1024 * 1024,
      swapTotal: 1024 * 1024 * 1024,
      diskUsed: 3.4 * 1024 ** 3,
      diskTotal: 20 * 1024 ** 3,
      uptimeSecs: 18 * 86400 + 9 * 3600 + 24 * 60,
      loads: [0.12, 0.16, 0.14],
      xrayState: "running",
      xrayVersion: "25.3.6",
      netUpBps: last.vpsUpBps,
      netDownBps: last.vpsDownBps,
      netSentTotal: 198.4e9,
      netRecvTotal: 184.1e9,
      tcpCount: 44,
      udpCount: 4,
      panelTransport: "ssh-tunnel",
    },
    clients: [
      {
        email: "Shared",
        enable: true,
        upBytes: 35.8e9,
        downBytes: 186.2e9,
        totalBytes: 2000e9,
        resetDay: 25,
        online: true,
        subId: "demo7a9f2c8e1b4d",
        subUrl: "http://203.0.113.88:2096/sub/demo7a9f2c8e1b4d",
      },
    ],
    localShield: {
      mihomoConnected: true,
      mihomoSource: "unix-socket",
      mode: "rule",
      localUpBps: last.localUpBps,
      localDownBps: last.localDownBps,
      localUpTotal: 1_240_000_000,
      localDownTotal: 6_820_000_000,
      activeConnections: 38,
      proxyConnections: 24,
      directConnections: 14,
      ipv6Disabled: true,
      tunEnabled: true,
      tunStack: "mixed",
      fakeIpEnabled: true,
      quicBlocked: true,
      tcpConcurrent: true,
      exitIpv4: "203.0.113.88",
      ipv6Leak: false,
      dnsLeak: false,
      dnsSummary: "Fake-IP 已接管 · 解析器：United States - Cloudflare",
      matchesVpsIp: true,
    },
    history,
  };

  const probes: AiProbeResult[] = [
    { name: "Anthropic API", host: "api.anthropic.com", ok: true, statusCode: 404, latencyMs: 168, coldLatencyMs: 318 },
    { name: "OpenAI API", host: "api.openai.com", ok: true, statusCode: 401, latencyMs: 184, coldLatencyMs: 342 },
    { name: "Gemini API", host: "generativelanguage.googleapis.com", ok: true, statusCode: 404, latencyMs: 152, coldLatencyMs: 289 },
    { name: "GitHub API", host: "api.github.com", ok: true, statusCode: 200, latencyMs: 196, coldLatencyMs: 356 },
    { name: "Google 204", host: "www.google.com", ok: true, statusCode: 204, latencyMs: 141, coldLatencyMs: 274 },
  ];

  const history24h: HistoryBucket[] = Array.from({ length: 96 }, (_, idx) => {
    const rev = 95 - idx;
    const p = rev * 0.25;
    const peak = rev >= 12 && rev <= 28 ? 14 : 0;
    const avg = Math.round(133 + peak + Math.sin(p) * 4.5);
    return {
      ts: now - rev * 15 * 60_000,
      avgRttMs: avg,
      p95RttMs: Math.round(avg + 8 + Math.abs(Math.cos(p * 1.4)) * 6),
      rttMethod: "uplink-tcp",
      state: "online",
      onlineSamples: 30,
      degradedSamples: 0,
      offlineSamples: 0,
      lossPct: 0,
      avgLocalDownBps: Math.round(2_600_000 + Math.abs(Math.cos(p)) * 3_200_000),
      avgVpsDownBps: Math.round(2_900_000 + Math.abs(Math.cos(p)) * 3_500_000),
      xuiConnected: true,
      samples: 30,
    };
  });

  const audit: AuditReport = {
    nodeId: DEMO_NODE_ID,
    checkedAt: new Date().toISOString(),
    score: 100,
    fail2banBannedTotal: 148,
    fail2banBannedCurrent: 2,
    items: [
      { key: "qdisc", label: "网卡队列 FQ (Fair Queue)", passed: true, actual: "fq (已持久化)", expected: "fq", severity: "critical" },
      { key: "bbr", label: "TCP 拥塞控制算法", passed: true, actual: "bbr", expected: "bbr", severity: "critical" },
      { key: "tfo", label: "TCP Fast Open (防 SYN 黑洞)", passed: true, actual: "0", expected: "0 (禁用)", severity: "warn" },
      { key: "ecn", label: "TCP ECN (防运营商丢包)", passed: true, actual: "0", expected: "0 (禁用)", severity: "warn" },
      { key: "keepalive", label: "TCP Keepalive 保活周期", passed: true, actual: "120s", expected: "120s", severity: "warn" },
      { key: "initcwnd", label: "默认路由初始拥塞窗口 (防首 RTT 爆丢)", passed: true, actual: "默认 (10)", expected: "默认或 <= 64", severity: "critical" },
      {
        key: "conntrack_loose",
        label: "Conntrack 乱序宽容 (防 UFW 误丢业务包)",
        passed: true,
        actual: "1 (放行乱序重连)",
        expected: "1",
        severity: "critical",
      },
      { key: "tcp_reordering", label: "TCP 乱序重传阈值", passed: true, actual: "3", expected: "3 (<= 16)", severity: "warn" },
      { key: "socket_buf", label: "Socket 缓冲上限 (防小内存坍塌)", passed: true, actual: "16 MB", expected: "<= 32 MB (1GB 推荐 16 MB)", severity: "warn" },
      { key: "xui", label: "3x-ui / Xray 守护进程", passed: true, actual: "active", expected: "active", severity: "critical" },
      { key: "ufw", label: "UFW 最小暴露防火墙", passed: true, actual: "Status: active", expected: "Status: active", severity: "critical" },
      {
        key: "dns",
        label: "DNS 上游可达性 (防握手 2s 卡顿)",
        passed: true,
        actual: "2 个上游均可达",
        expected: "仅保留可达上游 · timeout:1",
        severity: "critical",
      },
      { key: "swap", label: "小内存 Swap 防 OOM 保护", passed: true, actual: "已启用 (1GB)", expected: ">= 1GB Swap", severity: "info" },
      {
        key: "fail2ban",
        label: "Fail2ban SSH 防爆破",
        passed: true,
        actual: "运行中（当前封禁 2 / 累计 148）",
        expected: "sshd jail active",
        severity: "warn",
      },
      { key: "bt_block", label: "Xray 路由防 BT 污染", passed: true, actual: "已拦截", expected: "bittorrent -> blocked", severity: "warn" },
    ],
    error: null,
  };

  const carrierQuality: CarrierQualitySnapshot = {
    nodeId: DEMO_NODE_ID,
    updatedAt: now,
    error: null,
    carriers: [
      {
        key: "ct",
        label: "电信",
        target: "202.96.209.133",
        latestRttMs: 127,
        lossPct: 0.0,
        samples: Array.from({ length: 24 }, (_, i) => ({
          ts: now - (23 - i) * 60_000,
          rttMs: Math.round(126 + Math.sin(i * 0.5) * 4),
          lossPct: 0,
        })),
      },
      {
        key: "cu",
        label: "联通",
        target: "119.6.6.6",
        latestRttMs: 135,
        lossPct: 0.0,
        samples: Array.from({ length: 24 }, (_, i) => ({
          ts: now - (23 - i) * 60_000,
          rttMs: Math.round(134 + Math.cos(i * 0.45) * 3),
          lossPct: 0,
        })),
      },
      {
        key: "cm",
        label: "移动",
        target: "211.136.112.50",
        latestRttMs: 130,
        lossPct: 1.4,
        samples: Array.from({ length: 24 }, (_, i) => ({
          ts: now - (23 - i) * 60_000,
          rttMs: Math.round(130 + Math.sin(i * 0.6) * 5),
          lossPct: i === 1 ? 33.3 : 0,
        })),
      },
    ],
  };

  const wifiReport: LocalWifiReport = {
    checkedAt: new Date().toISOString(),
    platform: "macos",
    gatewayIp: "192.168.0.1",
    routerBrand: "Tenda (腾达)",
    routerAdminUrl: "http://192.168.0.1",
    wifiServiceRank: 1,
    serviceOrder: ["Wi-Fi", "Thunderbolt Bridge"],
    tunActive: true,
    radio: {
      interface: "en0",
      connected: true,
      phyMode: "802.11ax",
      band: "5GHz",
      channel: 52,
      channelWidthMhz: 160,
      isDfs: true,
      rssiDbm: -36,
      noiseDbm: -96,
      snrDb: 60,
      txRateMbps: 1921,
      mcsIndex: 9,
      security: "WPA2 Personal",
    },
    congestion5ghz: [
      { bandLabel: "36–48 低频", channels: "36, 40, 44, 48", neighborCount: 2, coChannelStrong: 0, isCurrent: false, recommended: false },
      { bandLabel: "52–64 DFS", channels: "52, 56, 60, 64", neighborCount: 0, coChannelStrong: 0, isCurrent: true, recommended: true },
      { bandLabel: "149–161 高频", channels: "149, 153, 157, 161", neighborCount: 4, coChannelStrong: 1, isCurrent: false, recommended: false },
    ],
    recommendedChannel: "52 (DFS · 160MHz)",
    hops: [
      { key: "gateway", label: "路由器网关", target: "192.168.0.1", sent: 10, received: 10, lossPct: 0, minMs: 1.4, avgMs: 2.3, maxMs: 4.1, jitterMs: 0.6 },
      { key: "cn_dns", label: "国内基准", target: "223.5.5.5", sent: 8, received: 8, lossPct: 0, minMs: 10.2, avgMs: 11.8, maxMs: 14.1, jitterMs: 1.1 },
      { key: "intl_dns", label: "海外基准", target: "1.1.1.1:443", sent: 6, received: 6, lossPct: 0, minMs: 132.0, avgMs: 135.4, maxMs: 141.2, jitterMs: 2.4 },
    ],
    bufferbloat: {
      downlinkMbps: 786.4,
      uplinkMbps: 142.8,
      idleLatencyMs: 14.2,
      loadedLatencyMs: 56.4,
      rpm: 1064,
      responsivenessGrade: "High",
      interfaceName: "en0",
      testEndpoint: "uslax1-edge.aaplimg.com",
    },
    score: 100,
    attribution: "全链路状态极佳：本机 Wi-Fi 网关 2.3ms + 跨洋 VPS 132ms，射频与代理通道均处于黄金状态。",
    attributionSource: "optimal",
    findings: [
      {
        severity: "OK",
        code: "ALL_OPTIMAL",
        title: "本机 Wi-Fi 与第一跳网络状态极佳",
        evidence: "5GHz · 信道 52 (160MHz) · SNR 60 dB",
        action: "保持当前 5GHz 配置与代理 TUN 状态即可，无需改动任何设置。",
        aiRiskSafe: true,
      },
    ],
    error: null,
  };

  const dayMs = 86_400_000;
  const checkedIso = new Date(now).toISOString();
  const ipCareState: IpCareNodeState = {
    latest: {
      nodeId: DEMO_NODE_ID,
      ip: "203.0.113.88",
      checkedAt: checkedIso,
      checkedAtMs: now,
      score: 98,
      riskLevel: "clean",
      expectedCountry: "US",
      asn: "AS174",
      org: "Cogent Communications / Residential ISP",
      countryCode: "US",
      city: "Los Angeles",
      asnType: "isp",
      companyType: "isp",
      isDualIsp: true,
      isDatacenter: false,
      isProxy: false,
      isVpn: false,
      isTor: false,
      isAbuser: false,
      ipapiAbuserScore: 0.0002,
      abuseipdbScore: 0,
      abuseipdbReports: 0,
      ipqsScore: 4,
      geoConsistent: true,
      geoChecks: [
        { provider: "ipquery.io", countryCode: "US", city: "Los Angeles", asn: "AS174", org: "Cogent Communications", ok: true },
        { provider: "ipwho.is", countryCode: "US", city: "Los Angeles", asn: "AS174", org: "Cogent Communications", ok: true },
        { provider: "ipinfo.io", countryCode: "US", city: "Los Angeles", asn: "AS174", org: "Cogent Communications", ok: true },
      ],
      dnsblChecked: 5,
      dnsblListed: 0,
      dnsblItems: [
        { zone: "b.barracudacentral.org", label: "Barracuda", listed: false, returnCode: null, error: null },
        { zone: "bl.spamcop.net", label: "SpamCop", listed: false, returnCode: null, error: null },
        { zone: "dnsbl-1.uceprotect.net", label: "UCEPROTECT L1", listed: false, returnCode: null, error: null },
        { zone: "dnsbl.dronebl.org", label: "DroneBL", listed: false, returnCode: null, error: null },
        { zone: "bl.blocklist.de", label: "Blocklist.de", listed: false, returnCode: null, error: null },
      ],
      googleRadar: {
        source: "ssh",
        googleJumpGl: "US",
        youtubePremiumGl: "US",
        youtubeMusicGl: "US",
        status: "ok",
        summary: "三项地区判定一致（US / US / US），无漂移",
      },
      aiRisks: [
        { key: "claude", name: "Claude", status: "clean", httpCode: 404, region: "US", detail: "API HTTP 404 · trace=US · warp=off" },
        { key: "chatgpt", name: "ChatGPT", status: "clean", httpCode: 200, region: "US", detail: "HTTP 200 · trace=US · warp=off" },
        { key: "gemini", name: "Gemini", status: "clean", httpCode: 200, region: "US", detail: "HTTP 200 · 出口正常可访问" },
      ],
      port25Outbound: "blocked",
      findings: [
        {
          severity: "OK",
          code: "ip_clean",
          title: "IP 纯净度与区域归属健康",
          evidence: "原生双 ISP · 5 项 DNSBL 已核验无命中 · Google 三核 US · AI 平台零出盾",
          action: "继续保持独享出口、关闭定位与防 BT 规则的日常养护习惯。",
        },
      ],
      driftAlerts: [],
      probeMode: "ssh+local",
      error: null,
    },
    history: [
      { offsetDays: 7, score: 96 },
      { offsetDays: 6, score: 97 },
      { offsetDays: 5, score: 97 },
      { offsetDays: 4, score: 98 },
      { offsetDays: 3, score: 96 },
      { offsetDays: 2, score: 98 },
      { offsetDays: 1, score: 98 },
      { offsetDays: 0, score: 98 },
    ].map(({ offsetDays, score }) => {
      const ts = now - offsetDays * dayMs;
      return {
        checkedAtMs: ts,
        checkedAt: new Date(ts).toISOString(),
        score,
        riskLevel: "clean",
        googleStatus: "ok",
        dnsblListed: 0,
        abuseipdbScore: 0,
        ipqsScore: 4,
        aiCleanCount: 3,
        aiTotalCount: 3,
      };
    }),
  };

  const leakResult: LeakCheckResult = {
    nodeId: DEMO_NODE.id,
    exitIpv4: snapshot.localShield.exitIpv4 ?? null,
    ipv6Leak: snapshot.localShield.ipv6Leak ?? null,
    dnsLeak: snapshot.localShield.dnsLeak ?? null,
    fakeIpIntercepted: true,
    dnsSummary: snapshot.localShield.dnsSummary ?? null,
    matchesVpsIp: snapshot.localShield.matchesVpsIp ?? null,
    checkedAt: new Date().toISOString(),
  };
  const sub = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("sub");
  if (sub !== "empty") snapshot.subscription = previewSubscriptionLive(sub !== "off", now);
  if (sub === "off" || sub === "empty") snapshot.localShield.mihomoConnected = false;
  return { snapshot, probes, audit, history24h, carrierQuality, wifiReport, ipCareState, leakResult };
}

export function buildPreviewStabilityReport(nodeId: string, range: StabilityRange, nowMs: number = Date.now()): StabilityReport {
  const hourMs = 3_600_000;
  const barCount = range === "24h" ? 48 : range === "7d" ? 56 : 60;
  const spanMs = range === "24h" ? 24 * hourMs : range === "7d" ? 7 * 24 * hourMs : range === "30d" ? 30 * 24 * hourMs : 45 * 24 * hourMs;
  const stepMs = Math.floor(spanMs / barCount);
  const start = nowMs - barCount * stepMs;
  const outageIdx = Math.floor(barCount * 0.72);
  const degradedIdx = Math.floor(barCount * 0.44);

  const statusBars: StabilitySlot[] = Array.from({ length: barCount }, (_, i) => {
    const startTs = start + i * stepMs;
    const isOutage = i === outageIdx;
    const isDegraded = i === degradedIdx && range !== "24h";
    return {
      startTs,
      endTs: startTs + stepMs,
      observed: true,
      state: isOutage ? "offline" : isDegraded ? "degraded" : "online",
      uptimePct: isOutage ? 76.67 : 100,
      avgRttMs: isOutage ? null : Math.round(132 + Math.sin(i * 0.45) * 6),
      outageCount: isOutage ? 1 : 0,
      offlineMs: isOutage ? 7 * 60_000 : 0,
      degradedMs: isDegraded ? 4 * 60_000 : 0,
    };
  });

  const curve: StabilityCurvePoint[] = statusBars.map((slot) => ({
    ts: slot.startTs,
    observed: slot.observed,
    state: slot.state,
    avgRttMs: slot.avgRttMs,
    p95RttMs: slot.avgRttMs != null ? slot.avgRttMs + 11 : null,
    lossPct: slot.state === "offline" ? 100 : slot.state === "degraded" ? 5 : 0,
    outageCount: slot.outageCount,
  }));

  const outageTs = start + outageIdx * stepMs;
  const incidents: StabilityIncident[] = [
    {
      id: `inc-${outageTs}`,
      kind: "offline",
      startedAt: outageTs,
      endedAt: outageTs + 7 * 60_000,
      durationMs: 7 * 60_000,
      sleepExcludedMs: 0,
      status: "resolved",
      reasonCode: "tun_fake_syn_blocked",
      reasonSummary: "全端口探测超时（已拦截本地 TUN 伪造握手）",
      failedProbes: 28,
      logSnippets: ["[Offline] 物理直连全端口超时，已拦截本地 TUN 2ms 假握手", "[Offline] 面板 HEAD 与 SSH 横幅探测均超时"],
    },
  ];
  if (range !== "24h") {
    const degTs = start + degradedIdx * stepMs;
    incidents.push({
      id: `inc-${degTs}`,
      kind: "degraded",
      startedAt: degTs,
      endedAt: degTs + 4 * 60_000,
      durationMs: 4 * 60_000,
      sleepExcludedMs: 0,
      status: "resolved",
      reasonCode: "ssh_tunnel_paused",
      reasonSummary: "SSH 面板加密隧道断开",
      failedProbes: 8,
      logSnippets: ["[Degraded] SSH 面板加密隧道重连中（4m 后自动恢复）"],
    });
  }

  return {
    nodeId,
    range,
    generatedAt: nowMs,
    observedSince: start,
    currentState: "online",
    summary: {
      uptimePct: range === "24h" ? 99.51 : 99.93,
      outageCount: 1,
      degradedCount: range === "24h" ? 0 : 1,
      totalOfflineMs: 7 * 60_000,
      totalDegradedMs: range === "24h" ? 0 : 4 * 60_000,
      longestOnlineMs: Math.round(spanMs * 0.72),
      observedMs: spanMs,
    },
    statusBars,
    curve,
    incidents,
  };
}

function previewSubscriptionLive(connected: boolean, now: number): SubscriptionLive {
  return {
    profileId: "preview-clash-1",
    delayMs: connected ? 68 : null,
    profileName: "自有订阅",
    nodeCount: PREVIEW_LINES.length - 2,
    userInfo: { upload: 9.6e9, download: 118.4e9, total: 400e9, expire: Math.round(now / 1000) + 86_400 * 23 },
    mihomoConnected: connected,
    selected: connected ? "⚡ 自动测速" : null,
    proxyName: connected ? "🇯🇵 东京 03 | IPLC" : null,
    proxyFlag: connected ? "🇯🇵" : "🌐",
  };
}

const line = (name: string, flag: string, region: string, delayMs: number | null): ProxyNode => ({
  name,
  kind: region ? "Vless" : "group",
  delayMs,
  flag,
  region,
});

const PREVIEW_LINES: ProxyNode[] = [
  line("⚡ 自动测速", "🌐", "", null),
  line("♻️ 故障转移", "🌐", "", null),
  line("🇭🇰 香港 01 | IPLC", "🇭🇰", "香港", 48),
  line("🇭🇰 香港 02", "🇭🇰", "香港", 61),
  line("🇭🇰 香港 03 | 家宽", "🇭🇰", "香港", 0),
  line("🇯🇵 东京 01", "🇯🇵", "日本", 92),
  line("🇯🇵 东京 03 | IPLC", "🇯🇵", "日本", 74),
  line("🇯🇵 大阪 02", "🇯🇵", "日本", 286),
  line("🇸🇬 新加坡 01", "🇸🇬", "新加坡", 136),
  line("🇸🇬 新加坡 02 | 原生", "🇸🇬", "新加坡", 151),
  line("🇺🇸 洛杉矶 01", "🇺🇸", "美国", 172),
  line("🇺🇸 圣何塞 02 | 原生", "🇺🇸", "美国", 189),
  line("🇺🇸 纽约 01", "🇺🇸", "美国", 236),
  line("🇹🇼 台北 01", "🇹🇼", "台湾", 83),
  line("🇬🇧 伦敦 01", "🇬🇧", "英国", 268),
  line("🇩🇪 法兰克福 01", "🇩🇪", "德国", 422),
];

export function buildPreviewCatalog(): ProxyCatalog {
  const mainNodes = PREVIEW_LINES.map((n) => ({ ...n }));
  const aiNodes: ProxyNode[] = [
    { name: "🇺🇸 洛杉矶 01", kind: "Vless", delayMs: 172, flag: "🇺🇸", region: "美国" },
    { name: "🇺🇸 圣何塞 02 | 原生", kind: "Vless", delayMs: 189, flag: "🇺🇸", region: "美国" },
    { name: "🇯🇵 东京 03 | IPLC", kind: "Vless", delayMs: 74, flag: "🇯🇵", region: "日本" },
    { name: "DIRECT", kind: "direct", delayMs: null, flag: "🌐", region: "" },
  ];
  return {
    connected: true,
    group: "🚀 节点选择",
    now: "⚡ 自动测速",
    leaf: "🇯🇵 东京 03 | IPLC",
    nodes: mainNodes,
    groups: [
      { name: "🚀 节点选择", now: "⚡ 自动测速", leaf: "🇯🇵 东京 03 | IPLC", nodes: mainNodes },
      { name: "🤖 AI 专线", now: "🇺🇸 圣何塞 02 | 原生", leaf: "🇺🇸 圣何塞 02 | 原生", nodes: aiNodes },
      { name: "🎬 流媒体", now: "🇭🇰 香港 01 | IPLC", leaf: "🇭🇰 香港 01 | IPLC", nodes: mainNodes.slice(2, 8) },
    ],
  };
}

export function buildPreviewExitProfile(): ExitProfileSnapshot {
  const now = Date.now();
  return {
    checkedAt: new Date(now).toISOString(),
    checkedAtMs: now,
    mode: "rule",
    activeProxy: "🇯🇵 东京 03 | IPLC",
    overseas: {
      ip: "203.0.113.88",
      flag: "🇺🇸",
      countryCode: "US",
      regionLabel: "美国 · Los Angeles",
      city: "Los Angeles",
      asn: "AS174",
      org: "Cogent Residential ISP",
      ipKind: "dual_isp",
      ipKindLabel: "原生双 ISP",
      purityScore: 98,
      purityLevel: "clean",
      isProxy: false,
      isVpn: false,
      isTor: false,
      isAbuser: false,
      dnsblChecked: 5,
      dnsblListed: 0,
      riskScore: 0.01,
    },
    aiExit: {
      ip: "198.51.100.24",
      flag: "🇺🇸",
      countryCode: "US",
      regionLabel: "美国 · San Jose",
      city: "San Jose",
      asn: "AS41378",
      org: "Residential Edge LLC",
      ipKind: "isp",
      ipKindLabel: "原生 ISP",
      purityScore: 95,
      purityLevel: "clean",
      isProxy: false,
      isVpn: false,
      isTor: false,
      isAbuser: false,
      dnsblChecked: 5,
      dnsblListed: 0,
      riskScore: 0.02,
    },
    aiSameAsOverseas: false,
    aiServices: [
      {
        key: "chatgpt",
        name: "ChatGPT",
        status: "clean",
        region: "US",
        exitIp: "198.51.100.24",
        exitSource: "cloudflare",
        latencyMs: 405,
        detail: "HTTP 200 · trace=US · warp=off",
      },
      {
        key: "claude",
        name: "Claude",
        status: "clean",
        region: "US",
        exitIp: "198.51.100.24",
        exitSource: "cloudflare",
        latencyMs: 168,
        detail: "API HTTP 404 · trace=US · warp=off",
      },
      {
        key: "gemini",
        name: "Gemini",
        status: "clean",
        region: "US",
        exitIp: "203.0.113.88",
        exitSource: "google",
        latencyMs: 152,
        detail: "HTTP 200 · 出口正常可访问",
      },
    ],
    webChecks: [
      { key: "google", name: "Google", ok: true, region: "US", latencyMs: 141, detail: "区域 US" },
      { key: "github", name: "GitHub", ok: true, region: "US", latencyMs: 166, detail: "连通正常" },
    ],
    direct: {
      ip: "116.228.0.1",
      location: "上海 · 电信",
      isp: "电信",
      latencyMs: 18,
      isDirect: true,
    },
    ipv6Leak: false,
    ipv6Status: "clean",
    ipv6Summary: "未检测到 IPv6 出站",
    googleRegion: "US",
    googleStatus: "ok",
    partial: false,
    error: null,
  };
}
