import type {
  AuditReport,
  LocalWifiReport,
  NodeConfig,
  PanelTransport,
  TelemetrySnapshot,
} from "../types/telemetry";
import { formatBytes } from "./format.ts";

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
        hint: "面板 Token 以明文跨公网传输：请按 Stage 5.5 配置 SSH 体检私钥以自动启用加密隧道",
      };
    default:
      return null;
  }
}

export function buildAiDeployPrompt(platform?: string): string {
  const isWin = platform?.toLowerCase() === "windows";
  const handoffHint = isWin
    ? "本地看板收件箱（`%USERPROFILE%\\.local\\share\\native-isp-vps\\inbox\\`，可经 `scripts/cockpit-handoff.ps1` 原子投递）"
    : "本地看板收件箱（`~/.local/share/native-isp-vps/inbox/`，可经 `scripts/cockpit-handoff.sh` 原子投递）";
  return `请使用 native-isp-vps skill 帮我全自动部署并调优海外 VPS（纯 TCP VLESS+Reality+Vision + BBR/FQ 内核加固 + 本机 Clash Verge Rev 优化），完成后按 Stage 5.5 将节点信息自动写入${handoffHint}实现免密自动接入。`;
}

export function buildAiRepairPrompt(
  node: NodeConfig | null,
  snap: TelemetrySnapshot | null,
  audit: AuditReport | null,
  wifiReport?: LocalWifiReport | null
): string {
  const lines: string[] = [
    "请使用 `native-isp-vps` skill 帮我排查并修复以下本地看板检测到的异常（以下诊断信息已自动脱敏）：",
    "",
    `- 节点名称：${node ? node.name : "当前节点"}`,
    `- 节点目标端口：${node?.vlessPort ?? 443}/tcp（Reality 目标：${node?.realityTarget ?? "未记录"}）`,
  ];

  if (snap) {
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
        "- [安全] 看板访问 3x-ui 面板 API 为明文 HTTP（Token 可被链路窃听）：请按 Stage 5.5 写入 SSH 体检公钥，看板将自动切换为 SSH 加密隧道"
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
      `- 归因结论：${wifiReport.attribution}`
    );
    const wifiIssues = wifiReport.findings.filter((f) => f.severity !== "OK");
    for (const item of wifiIssues) {
      lines.push(`- [${item.severity}] ${item.title}（${item.evidence}）`);
    }
  }

  if (audit) {
    const failed = audit.items.filter((i) => !i.passed);
    if (failed.length > 0) {
      lines.push("", "### SSH 深度体检未通过项：");
      for (const item of failed) {
        lines.push(`- [未通过] ${item.label}：当前为 \`${item.actual || "空"}\`，期望 \`${item.expected}\``);
      }
    } else if (audit.error) {
      lines.push("", `### SSH 体检提示：${audit.error}`);
    }
  }

  lines.push(
    "",
    "请按 `native-isp-vps` 的 Stage 1 / Stage 3 / Stage 5（VPS 侧）与 Stage 6（本机 Wi-Fi 侧，严守 AI 风控零改动红线：不关 TUN、不改代理节点）逐项核验并修复，修复后重新端到端验真。"
  );

  return lines.join("\n");
}

export function buildWifiOptimizePrompt(
  report: LocalWifiReport | null,
  snap: TelemetrySnapshot | null,
  platform?: string
): string {
  const effectivePlatform = (report?.platform ?? platform ?? "").toLowerCase();
  const isWin = effectivePlatform.includes("win");
  const lines: string[] = [
    "请使用 `native-isp-vps` skill 的 **Stage 6 · 本机 Wi-Fi 与路由器深度调优（AI 风控零改动）** 帮我优化本机 Wi-Fi 与路由器配置。",
    "",
    "### 安全红线（必须严格遵守）",
    "- 本机正在使用海外 AI 工具，**绝对禁止关闭代理 TUN、禁止改动代理规则/VPS 节点、禁止修改 WAN/PPPoE/IPv6、禁止重启路由器或光猫**。",
    "- 仅聚焦物理层与零风控优化：Wi-Fi 服务优先级、5GHz 干净信道、160MHz/80MHz 频宽、OFDMA、消除贴脸光猫同频干扰，并在改 DFS 信道后校验未回落 2.4GHz。",
  ];

  if (report) {
    const r = report.radio;
    lines.push(
      "",
      "### 本地看板串行体检基线（已自动脱敏）",
      `- 平台：${report.platform} · 本机 Wi-Fi 评分：${report.score}/100 · 代理 TUN 在线：${report.tunActive ? "是" : "否"}`,
      `- 路由器网关：${report.gatewayIp ?? "未知"}${report.routerBrand ? `（识别品牌：${report.routerBrand}）` : ""}${report.routerAdminUrl ? ` · 后台 ${report.routerAdminUrl}` : ""}`,
      `- 射频参数：${r.phyMode ?? "未知"} · ${r.band} · 信道 ${r.channel ?? "--"}${r.isDfs ? " (DFS)" : ""}${r.channelWidthMhz ? ` / ${r.channelWidthMhz}MHz` : ""} · RSSI ${r.rssiDbm ?? "--"} dBm / 底噪 ${r.noiseDbm ?? "--"} dBm（SNR ${r.snrDb ?? "--"} dB）· 协商 ${r.txRateMbps != null ? `${Math.round(r.txRateMbps)} Mbps` : "--"}${r.mcsIndex != null ? ` (MCS ${r.mcsIndex})` : ""}`,
      `- 网络服务顺位：Wi-Fi 第 ${report.wifiServiceRank ?? "--"} 位（顺序：${report.serviceOrder.join(" → ") || "未读取"}）`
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
          `- ${h.label} (${h.target})：均值 ${h.avgMs ?? "--"}ms · 峰值 ${h.maxMs ?? "--"}ms · 抖动 ±${h.jitterMs ?? "--"}ms · 丢包 ${h.lossPct}%`
        );
      }
    }

    if (snap?.rttMs != null) {
      lines.push(`- 跨洋 VPS 实测 RTT（物理网卡直测）：${Math.round(snap.rttMs)}ms（抖动 ±${snap.jitterMs}ms）`);
    }

    if (report.bufferbloat) {
      const bb = report.bufferbloat;
      lines.push(
        `- Bufferbloat / 吞吐：下行 ${bb.downlinkMbps ?? "--"} Mbps · 上行 ${bb.uplinkMbps ?? "--"} Mbps · 空载 ${bb.idleLatencyMs ?? "--"}ms · 满载 ${bb.loadedLatencyMs ?? "--"}ms · ${bb.rpm ?? "--"} RPM (${bb.responsivenessGrade ?? "--"}) · 接口 ${bb.interfaceName ?? "--"}`
      );
    }

    lines.push("", "### 自动定位的问题列表：");
    for (const f of report.findings) {
      lines.push(`- [${f.severity}] ${f.title}：${f.evidence} → ${f.action}`);
    }
  } else {
    lines.push(
      "",
      isWin
        ? "（尚未在看板运行基线体检，请直接在看板点击「快速体检」或按 Stage 6 使用 Windows 原生 WLAN / `netsh wlan show interfaces` + `ping` 串行采集基线。）"
        : "（尚未在看板运行基线体检，请直接先按 Stage 6 运行严格串行体检脚本 `scripts/mac-wifi-diag.sh` 采集基线。）"
    );
  }

  lines.push(
    "",
    "请给出按 P0/P1/P2 排序的优化计划，引导我（或由我提供网关密码后安全代操作）完成调优，并在复测后输出优化前后硬核对比表。"
  );

  return lines.join("\n");
}
