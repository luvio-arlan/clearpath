import { describePanelTransport } from "./format.ts";
import { lineHeadline } from "./lines.ts";
import { localRate } from "./trafficChart.ts";
import type { NodeConfig, TelemetrySnapshot } from "../types/telemetry.ts";

export const TRAY_OPTIONS = [
  { id: "speed-rtt", label: "网速与延迟" },
  { id: "rtt-only", label: "仅延迟" },
  { id: "dot-only", label: "仅图标" },
] as const;

export function vpsTray(node: NodeConfig, snapshot: TelemetrySnapshot | null) {
  const xui = snapshot?.xui;
  const connected = Boolean(xui?.connected);
  const configured = Boolean(node.panelConfigured || node.panelUrl.trim()) || Boolean(xui?.panelTransport && xui.panelTransport !== "none");
  const transport = describePanelTransport(xui?.panelTransport);
  const xray = xui?.xrayState === "running" ? "Xray 运行中" : xui?.xrayState && xui.xrayState !== "unknown" ? `Xray ${xui.xrayState}` : "面板已连接";
  const subtitle = connected
    ? transport
      ? `${transport.label} · ${xray}`
      : xray
    : !configured
      ? "未配置 3x-ui 面板"
      : xui?.error || (transport ? `${transport.label}…` : "正在连接主机面板…");
  const emptyTrafficText = !configured ? "未配置主机面板，暂无法采集流量" : xui?.error || "正在连接主机面板…";
  const quotaKnown =
    connected || (snapshot?.clients.length ?? 0) > 0 || (xui?.hostMonthlyBytes ?? 0) > 0 || (xui?.netSentTotal ?? 0) + (xui?.netRecvTotal ?? 0) > 0;
  return { connected, configured, subtitle, emptyTrafficText, quotaKnown };
}

export function localTray(snapshot: TelemetrySnapshot | null, now = Date.now()) {
  const shield = snapshot?.localShield;
  const rate = localRate(undefined, snapshot, now);
  const live = snapshot?.subscription;
  const online = Boolean(shield?.mihomoConnected);
  const direct = online && shield?.mode?.toLowerCase() === "direct";
  const active = online && !direct && live?.mihomoConnected;
  const line = live ? lineHeadline(active ? live : { ...live, mihomoConnected: false }) : null;
  const badge = !shield
    ? { status: "idle", label: "读取中" }
    : !online
      ? { status: "idle", label: "未开启" }
      : direct
        ? { status: "degraded", label: "直连" }
        : shield.ipv6Leak === true
          ? { status: "critical", label: "IPv6 泄露" }
          : { status: "optimal", label: "运行中" };
  return {
    online,
    badge,
    title: direct ? "本机直连" : line?.title || "澄径 Clearpath",
    subtitle: direct ? "当前流量不经过代理线路" : active && live.proxyName ? line?.subtitle : live ? `${live.nodeCount} 条线路` : "本机代理",
    cc: active ? line?.cc : null,
    down: rate?.down ?? null,
    up: rate?.up ?? null,
    delay: active ? (live.delayMs ?? null) : null,
    connections: online ? (shield?.activeConnections ?? null) : null,
    ipv6: online && !direct && shield?.ipv6Leak != null ? (shield.ipv6Leak ? "有泄露" : "未发现") : "—",
  };
}
