import type {
  AuditItem,
  AuditReport,
  IpCareReport,
  LocalWifiReport,
  NodeConfig,
  PanelTransport,
  StabilityReport,
  TelemetrySnapshot,
} from "../types/telemetry";
import { describeRttMethod, formatBytes } from "./format.ts";
import { describeIncidentBadge, formatDurationMs, formatIncidentWindow, formatUptimePct } from "./stability.ts";

const privateKeyBlock = /-----BEGIN [^\r\n]*?PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n]*?PRIVATE KEY-----|$)/gi;

// Discard the whole diagnostic line: cached values may contain spaces, quoting, or several secrets.
function hideCredentials(text: string): string {
  const credential = /\bBearer\s+\S|(?:authorization|password|passwd|token|secret|api[\s_-]?key|private[\s_-]?key|密码|密钥)["']?\s*[:=：]|[?&]key=/i;
  return text
    .replace(privateKeyBlock, "[含凭据信息，已隐藏]")
    .split("\n").map((line) => credential.test(line) ? "[含凭据信息，已隐藏]" : line).join("\n");
}

function diagnosticText(lines: string[], identifiers: (string | null | undefined)[]): string {
  let text = hideCredentials(lines.join("\n")).replace(/\b(?:https?|vless):\/\/[^\s）)]+/gi, "[地址已隐藏]");
  text = text.replace(/(?<![\da-f:])(?:[\da-f]{0,4}:){2,8}(?:\d{1,3}(?:\.\d{1,3}){3}|[\da-f]{0,4})(?![\da-f:])(?:%[\w.-]+)?/gi, (candidate) => {
    try {
      new URL(`http://[${candidate.split("%", 1)[0]}]/`);
      return "[IP 已隐藏]";
    } catch {
      return candidate;
    }
  });
  for (const value of identifiers.filter((id): id is string => Boolean(id)).sort((a, b) => b.length - a.length)) {
    text = text.replaceAll(value, "[已隐藏]");
  }
  return text.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[IP 已隐藏]");
}

interface PanelTransportInfo {
  label: string;
  secure: boolean;
  hint: string;
}

/** Human-readable panel API transport (`null` before the first real poll / in demo mode). */
export function describePanelTransport(
  transport: PanelTransport | "" | undefined
): PanelTransportInfo | null {
  switch (transport) {
    case "ssh-tunnel":
      return { label: "SSH 加密隧道", secure: true, hint: "Token / 密码经 SSH 加密传输，从不明文出网" };
    case "tls":
      return { label: "HTTPS", secure: true, hint: "面板 API 经 TLS 加密" };
    case "paused":
      return {
        label: "隧道重连中",
        secure: true,
        hint: "SSH 隧道暂时中断：为防 Token 明文泄露已暂停面板 API，恢复后自动继续",
      };
    case "plaintext":
      return {
        label: "明文 HTTP ⚠",
        secure: false,
        hint: "面板 Token 以明文跨公网传输：请按 Stage 3 配置 SSH 体检私钥以自动启用加密隧道",
      };
    default:
      return null;
  }
}

export function buildAiDeployPrompt(platform?: string): string {
  const isWin = platform?.toLowerCase() === "windows";
  const handoffHint = isWin
    ? "本地看板收件箱（`%USERPROFILE%\\.local\\share\\clearpath\\inbox\\`，可经 `scripts/cockpit-handoff.ps1` 原子投递）"
    : "本地看板收件箱（`~/.local/share/clearpath/inbox/`，可经 `scripts/cockpit-handoff.sh` 原子投递）";
  return `请使用 clearpath skill 帮我按 Stage 0–2 完成这台 Linux 主机的基线验收、BBR/FQ 内核调优、可达 DNS 与安全加固，完成后按 Stage 3 生成只读体检密钥并将主机信息写入${handoffHint}实现免密自动接入。`;
}

export function ipCareScore(report?: IpCareReport | null): number | null {
  if (!report || report.error || !["clean", "watch", "high"].includes(report.riskLevel)) return null;
  return Number.isFinite(report.score) ? report.score : null;
}

export function auditOutcome(item: AuditItem): boolean | null {
  // Older caches stored both true and false for probes that could not run.
  if ((item.key === "dns" && item.actual === "未探测（VPS 缺少 python3 / dig）") ||
      (item.key === "bt_block" && item.actual === "无法核验")) return null;
  return item.passed;
}

/** Failures first, then unverifiable items, then passes; stable within each group. */
export function partitionAudit(items: AuditItem[]): { attention: AuditItem[]; passed: AuditItem[] } {
  const rank = (item: AuditItem) => {
    const outcome = auditOutcome(item);
    return outcome === false ? 0 : outcome === null ? 1 : 2;
  };
  const attention = items.filter((item) => rank(item) < 2).sort((a, b) => rank(a) - rank(b));
  return { attention, passed: items.filter((item) => rank(item) === 2) };
}

export function summarizeAudit(report: AuditReport | null) {
  const outcomes = report?.items.map(auditOutcome) ?? [];
  const checked = outcomes.filter((result) => result !== null).length;
  const passed = outcomes.filter((result) => result === true).length;
  return { checked, passed, unknown: outcomes.length - checked, score: checked ? Math.round(100 * passed / checked) : null };
}

function formatIpCareSummaryLines(ipCareReport: IpCareReport): string[] {
  const score = ipCareScore(ipCareReport);
  if (score === null) return ["- 纯净度评分：不可用，当前证据不足以判断风险。"];
  const lines: string[] = [];
  const ispDesc =
    ipCareReport.isDualIsp === true
      ? "原生双 ISP"
      : ipCareReport.isDatacenter === true
        ? "数据中心 IP"
        : ipCareReport.asnType || ipCareReport.companyType || "未知属性";
  const location = [ipCareReport.countryCode, ipCareReport.city].filter(Boolean).join(" · ") || "未知";
  const google = ipCareReport.googleRadar;

  lines.push(
    `- 纯净度评分：${score}/100（风险等级：${ipCareReport.riskLevel} · 探测视角：${ipCareReport.probeMode}）`,
    `- 出口归属：${ipCareReport.asn ?? "未知 ASN"} ${ipCareReport.org ?? ""} · ${ispDesc} · 归属地 ${location}（多源一致=${ipCareReport.geoConsistent ? "是" : "否"}）`,
    `- Google 地区判定：状态=${google.status}（Jump=${google.googleJumpGl ?? "--"} / YT Prem=${google.youtubePremiumGl ?? "--"} / YT Music=${google.youtubeMusicGl ?? "--"}）`,
    `- 风险与黑名单：DNSBL 命中 ${ipCareReport.dnsblListed}/${ipCareReport.dnsblChecked} · 25 端口出站=${ipCareReport.port25Outbound}${ipCareReport.abuseipdbScore != null ? ` · AbuseIPDB=${ipCareReport.abuseipdbScore}%` : ""}${ipCareReport.ipqsScore != null ? ` · IPQS=${ipCareReport.ipqsScore}` : ""}`
  );

  const aiAbnormal = ipCareReport.aiRisks.filter((item) => item.status !== "clean");
  if (aiAbnormal.length > 0) {
    lines.push(
      `- AI 平台风控异常：${aiAbnormal
        .map((a) => `${a.name}=${a.status}${a.httpCode ? ` (HTTP ${a.httpCode})` : ""}${a.region ? ` [${a.region}]` : ""}`)
        .join("；")}`
    );
  }

  if (ipCareReport.driftAlerts.length > 0) {
    lines.push(`- [漂移预警] ${ipCareReport.driftAlerts.length} 项`);
  }

  const listedZones = ipCareReport.dnsblItems.filter((d) => d.listed);
  if (listedZones.length > 0) {
    lines.push(
      `- [黑名单命中] ${listedZones.map((d) => `${d.label} (${d.zone})`).join("、")}`
    );
  }

  const abnormalFindings = ipCareReport.findings.filter((f) => f.severity !== "OK");
  for (const f of abnormalFindings) {
    lines.push(`- [${f.severity}] ${f.title}`);
  }
  return lines;
}

function hasIpCareAnomaly(report: IpCareReport): boolean {
  const googleBad =
    report.googleRadar.status === "cn_locked" || report.googleRadar.status === "drifted";
  const aiBad = report.aiRisks.some((a) => a.status === "challenge" || a.status === "blocked");
  const findingBad = report.findings.some((f) => f.severity !== "OK");
  return (
    report.riskLevel !== "clean" ||
    googleBad ||
    report.dnsblListed > 0 ||
    report.driftAlerts.length > 0 ||
    aiBad ||
    findingBad ||
    Boolean(report.error)
  );
}

export function buildAiRepairPrompt(
  node: NodeConfig | null,
  snap: TelemetrySnapshot | null,
  audit: AuditReport | null,
  wifiReport?: LocalWifiReport | null,
  ipCareReport?: IpCareReport | null,
  recentLogs: string[] = [],
  stability?: StabilityReport | null
): string {
  const lines: string[] = [
    "请使用 `clearpath` skill 帮我排查并修复以下本地看板检测到的异常（以下诊断信息已自动脱敏）：",
    "",
    `- 节点目标端口：${node?.vlessPort ?? 443}/tcp`,
  ];

  if (snap && (!node || snap.nodeId === node.id)) {
    lines.push(
      `- 实时链路：健康分 ${snap.healthScore}/100 · RTT ${snap.rttMs != null ? `${snap.rttMs}ms` : "超时"} · 抖动 ±${snap.jitterMs}ms · 丢包 ${snap.packetLossPct}%`
    );
    lines.push(
      `- VPS 资源：CPU ${snap.xui.cpuPercent.toFixed(1)}% · RAM ${formatBytes(snap.xui.memUsed)}/${formatBytes(snap.xui.memTotal)} · Swap ${formatBytes(snap.xui.swapUsed)}/${formatBytes(snap.xui.swapTotal)} · Xray ${snap.xui.xrayState}`
    );
    const sh = snap.localShield;
    lines.push(
      `- 本机 Clash Verge Rev：${sh.mihomoConnected ? `已连接 (${sh.mihomoSource})` : "未连接"} · TUN=${sh.tunEnabled ? sh.tunStack ?? "on" : "off"} · IPv6禁用=${String(sh.ipv6Disabled)} · QUIC拦截=${String(sh.quicBlocked)} · IPv6泄露=${String(sh.ipv6Leak)}`
    );
    if (snap.xui.panelTransport === "plaintext") {
      lines.push(
        "- [安全] 看板访问 3x-ui 面板 API 为明文 HTTP（Token 可被链路窃听）：请按 Stage 3 写入 SSH 体检公钥，看板将自动切换为 SSH 加密隧道"
      );
    }
  }

  if (wifiReport) {
    const r = wifiReport.radio;
    const gw = wifiReport.hops.find((h) => h.key === "gateway");
    lines.push(
      "",
      "### 本机 Wi-Fi 与第一跳诊断摘要：",
      `- 评分 ${wifiReport.score}/100 · 频段 ${r.band} · 信道 ${r.channel ?? "--"}${r.channelWidthMhz ? ` (${r.channelWidthMhz}MHz)` : ""} · SNR ${r.snrDb ?? "--"} dB · 协商 ${r.txRateMbps != null ? `${Math.round(r.txRateMbps)} Mbps` : "--"}`,
      `- 路由器网关：均值 ${gw?.avgMs != null ? `${gw.avgMs}ms` : "--"} · 抖动 ±${gw?.jitterMs ?? "--"}ms · 丢包 ${gw?.lossPct ?? "--"}% · Wi-Fi 服务顺位 #${wifiReport.wifiServiceRank ?? "--"}`,
      `- 归因类型：${wifiReport.attributionSource}`
    );
    const wifiIssues = wifiReport.findings.filter((f) => f.severity !== "OK");
    for (const item of wifiIssues) {
      lines.push(`- [${item.severity}] ${item.title}`);
    }
  }

  if (audit && (!node || audit.nodeId === node.id)) {
    const failed = audit.items.filter((i) => auditOutcome(i) === false);
    if (failed.length > 0) {
      lines.push("", "### SSH 深度体检未通过项：");
      for (const item of failed) {
        lines.push(`- [未通过] ${item.label}`);
      }
    } else if (audit.error) {
      lines.push("", "### SSH 体检未完成，请在本机查看错误详情。");
    }
  }

  if (ipCareReport && (!node || ipCareReport.nodeId === node.id) && hasIpCareAnomaly(ipCareReport)) {
    lines.push("", "### IP 养护体检异常：");
    lines.push(...formatIpCareSummaryLines(ipCareReport));
    if (ipCareReport.error) {
      lines.push("- [体检提示] 部分探测未完成，详细错误仅在本机展示。");
    }
  }

  if (
    stability &&
    (!node || stability.nodeId === node.id) &&
    (stability.incidents.length > 0 ||
      stability.currentState !== "online" ||
      (stability.summary.uptimePct != null && stability.summary.uptimePct < 100))
  ) {
    const s = stability.summary;
    lines.push(
      "",
      `### 节点稳定性与近期断线记录（范围 ${stability.range}，已自动脱敏）：`,
      `- 可用率 ${formatUptimePct(s.uptimePct)} · 断线 ${s.outageCount} 次 · 降级 ${s.degradedCount} 次 · 累计离线 ${formatDurationMs(s.totalOfflineMs)} · 最长在线 ${formatDurationMs(s.longestOnlineMs)}（有效观测 ${formatDurationMs(s.observedMs)}）`
    );
    for (const inc of stability.incidents.slice(0, 5)) {
      const badge = describeIncidentBadge(inc.status, inc.kind);
      lines.push(
        `- [${badge.label}] ${formatIncidentWindow(inc.startedAt, inc.endedAt)} · 持续 ${formatDurationMs(inc.durationMs)} · ${inc.reasonSummary}（异常探测 ${inc.failedProbes} 次）`
      );
      for (const snippet of inc.logSnippets.slice(0, 2)) {
        lines.push(`  · ${snippet}`);
      }
    }
  }

  const problems = recentLogs.join("\n").replace(privateKeyBlock, "[含凭据信息，已隐藏]").split("\n")
    .filter((line) => line.includes("[warn]") || line.includes("[panic]")).slice(-15);
  if (problems.length > 0) {
    lines.push("", "### 本机最近异常日志（IP 已脱敏）：", "```", ...problems, "```");
  }

  lines.push(
    "",
    "请按 `clearpath` skill 的 Stage 1 / Stage 2（主机内核、DNS 与加固）、Stage 4（本机 Wi-Fi，只调物理层：不关 TUN、不改上层路由）与 Stage 5（IP 信誉只读巡检与申诉）逐项核验并修复，修复后重新端到端验真。"
  );

  return diagnosticText(lines, [node?.host, node?.sshKeyPath, ipCareReport?.ip, wifiReport?.gatewayIp]);
}

export function buildIpCareAppealSummary(
  node: NodeConfig | null,
  report: IpCareReport | null
): string {
  const ip = report?.ip || node?.host || "N/A";
  const asnOrg =
    [report?.asn, report?.org].filter(Boolean).join(" / ") || node?.ispTag || "Unknown ISP";
  const expectedCountry = report?.expectedCountry || report?.countryCode || "Unknown";
  const expectedCity = node?.city || "Unknown";
  const google = report?.googleRadar;
  const googleLine = google
    ? `Google Search/Jump=${google.googleJumpGl ?? "N/A"}, YouTube Premium=${google.youtubePremiumGl ?? "N/A"}, YouTube Music=${google.youtubeMusicGl ?? "N/A"} (status=${google.status})`
    : "Not probed yet";
  const geoChecks =
    report && report.geoChecks.length > 0
      ? report.geoChecks
          .map(
            (g) =>
              `${g.provider}: ${g.ok ? [g.countryCode, g.city].filter(Boolean).join(", ") || "OK" : "failed"}`
          )
          .join(" | ")
      : "No GeoIP cross-check records";

  return hideCredentials([
    "IP Geolocation / Reputation Verification Summary",
    `- IP Address: ${ip}`,
    `- ASN / ISP Organization: ${asnOrg}`,
    `- Expected Location: ${expectedCountry} / ${expectedCity}`,
    `- Current Google / YouTube Detected Region: ${googleLine}`,
    `- Multi-Source GeoIP Cross-Check: ${geoChecks}`,
    `- DNSBL Status: ${report ? `${report.dnsblListed}/${report.dnsblChecked} listed` : "Not checked"}`,
    "Please verify the geolocation mapping against your records and correct it if necessary.",
  ].join("\n"));
}

export function buildIpCarePrompt(
  node: NodeConfig | null,
  report: IpCareReport | null
): string {
  const lines: string[] = [
    "请使用 `clearpath` skill 的 **Stage 5 · 云主机公网 IP 信誉度只读巡检** 帮我分析当前节点 IP 的纯净度与风控状态（以下诊断包已自动脱敏，不含任何 API Key 或密码）：",
    "",
  ];

  if (report) {
    lines.push("", "### IP 养护雷达实测结果：");
    lines.push(...formatIpCareSummaryLines(report));
    if (report.geoChecks.length > 0) {
      lines.push(
        `- 多源 GeoIP 交叉核验：${report.geoChecks
          .map((g) => `${g.provider}=${g.ok ? `${g.countryCode ?? "--"}/${g.city ?? "--"}` : "失败"}`)
          .join("；")}`
      );
    }
    if (report.error) {
      lines.push("- 部分探测未完成，详细错误仅在本机展示。");
    }
  } else {
    lines.push("", "（当前节点尚未执行 IP 养护体检，请先在 Clearpath 看板的「IP 养护」页面运行一次体检，或按 Stage 5 排查。）");
  }

  lines.push(
    "",
    "请重点协助：",
    "1. 核查 VPS 侧源头防污染（Xray 路由拦截 BitTorrent、关闭 25 端口出站、独享防滥用）；",
    "2. 核查客户端地区一致性（禁用移动/桌面定位回传、关闭 IPv6 与 QUIC 泄露）；",
    "3. 若存在 Google 地区判定异常/漂移或 DNSBL 命中，给出官方合规纠偏表单提交文案与主机商换 IP 决策建议。"
  );

  return diagnosticText(lines, [node?.host, node?.sshKeyPath, report?.ip]);
}

export function buildWifiOptimizePrompt(
  report: LocalWifiReport | null,
  snap: TelemetrySnapshot | null,
  platform?: string
): string {
  const effectivePlatform = (report?.platform ?? platform ?? "").toLowerCase();
  const isWin = effectivePlatform.startsWith("win");
  const lines: string[] = [
    "请使用 `clearpath` skill 的 **Stage 4 · 本机 Wi-Fi 与路由器深度调优** 帮我优化本机 Wi-Fi 与路由器配置。",
    "",
    "### 安全红线（必须严格遵守）",
    "- 本机正在使用海外 AI 工具，**绝对禁止关闭代理 TUN、禁止改动代理规则/VPS 节点、禁止修改 WAN/PPPoE/IPv6、禁止重启路由器或光猫**。",
    "- 仅聚焦物理层优化：Wi-Fi 服务优先级、5GHz 干净信道、160MHz/80MHz 频宽、OFDMA、消除贴脸光猫同频干扰，并在改 DFS 信道后校验未回落 2.4GHz。",
  ];

  if (report) {
    const r = report.radio;
    lines.push(
      "",
      "### 本地看板串行体检基线（已自动脱敏）",
      `- 平台：${report.platform} · 本机 Wi-Fi 评分：${report.score}/100 · 代理 TUN 在线：${report.tunActive ? "是" : "否"}`,
      `- 路由器品牌：${report.routerBrand ?? "未知"}`,
      `- 射频参数：${r.phyMode ?? "未知"} · ${r.band} · 信道 ${r.channel ?? "--"}${r.isDfs ? " (DFS)" : ""}${r.channelWidthMhz ? ` / ${r.channelWidthMhz}MHz` : ""} · RSSI ${r.rssiDbm ?? "--"} dBm / 底噪 ${r.noiseDbm ?? "--"} dBm（SNR ${r.snrDb ?? "--"} dB）· 协商 ${r.txRateMbps != null ? `${Math.round(r.txRateMbps)} Mbps` : "--"}${r.mcsIndex != null ? ` (MCS ${r.mcsIndex})` : ""}`,
      `- 网络服务顺位：Wi-Fi 第 ${report.wifiServiceRank ?? "--"} 位`
    );

    if (report.congestion5ghz.length > 0) {
      lines.push(
        `- 周边 5GHz 信道占用：${report.congestion5ghz
          .map(
            (b) =>
              `${b.bandLabel}=${b.neighborCount}个邻居${b.coChannelStrong > 0 ? `(含${b.coChannelStrong}个强干扰)` : ""}${b.isCurrent ? "[当前]" : ""}`
          )
          .join("；")}`
      );
      if (report.recommendedChannel) {
        lines.push(`- 看板建议目标信道/频宽：${report.recommendedChannel}`);
      }
    }

    if (report.hops.length > 0) {
      lines.push("", "### 串行延迟阶梯：");
      for (const h of report.hops) {
        lines.push(
          `- ${h.label}：均值 ${h.avgMs ?? "--"}ms · 峰值 ${h.maxMs ?? "--"}ms · 抖动 ±${h.jitterMs ?? "--"}ms · 丢包 ${h.lossPct}%`
        );
      }
    }

    if (snap?.rttMs != null) {
      lines.push(`- 跨洋 VPS 实测 RTT（${describeRttMethod(snap.rttMethod).label}）：${Math.round(snap.rttMs)}ms（抖动 ±${snap.jitterMs}ms）`);
    }

    if (report.bufferbloat) {
      const bb = report.bufferbloat;
      lines.push(
        `- Bufferbloat / 吞吐：下行 ${bb.downlinkMbps ?? "--"} Mbps · 上行 ${bb.uplinkMbps ?? "--"} Mbps · 空载 ${bb.idleLatencyMs ?? "--"}ms · 满载 ${bb.loadedLatencyMs ?? "--"}ms · ${bb.rpm ?? "--"} RPM (${bb.responsivenessGrade ?? "--"}) · 接口 ${bb.interfaceName ?? "--"}`
      );
    }

    lines.push("", "### 自动定位的问题列表：");
    for (const f of report.findings) {
      lines.push(`- [${f.severity}] ${f.title}`);
    }
  } else {
    lines.push(
      "",
      isWin
        ? "（尚未在看板运行基线体检，请直接在看板点击「快速体检」或按 Stage 4 使用 Windows 原生 WLAN / `netsh wlan show interfaces` + `ping` 串行采集基线。）"
        : "（尚未在看板运行基线体检，请直接先按 Stage 4 运行严格串行体检脚本 `scripts/mac-wifi-diag.sh` 采集基线。）"
    );
  }

  lines.push(
    "",
    "请给出按 P0/P1/P2 排序的优化计划，引导我（或由我提供网关密码后安全代操作）完成调优，并在复测后输出优化前后硬核对比表。"
  );

  return diagnosticText(lines, [report?.gatewayIp, ...(report?.hops.map((hop) => hop.target) ?? [])]);
}
