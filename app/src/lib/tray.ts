import { lineHeadline } from "./lines.ts";
import type { TelemetrySnapshot } from "../types/telemetry.ts";

export const TRAY_OPTIONS = [
  { id: "speed-rtt", label: "网速与延迟" },
  { id: "rtt-only", label: "仅延迟" },
  { id: "dot-only", label: "仅图标" },
] as const;

export function localTray(snapshot: TelemetrySnapshot | null) {
  const shield = snapshot?.localShield;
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
    subtitle: direct ? "当前流量不经过代理线路"
      : active && live.proxyName ? line?.subtitle
      : live ? `${live.nodeCount} 条线路` : "本机代理",
    cc: active ? line?.cc : null,
    down: online ? shield?.localDownBps : null,
    up: online ? shield?.localUpBps : null,
    delay: active ? live.delayMs ?? null : null,
    connections: online ? shield?.activeConnections ?? null : null,
    ipv6: online && !direct && shield?.ipv6Leak != null ? (shield.ipv6Leak ? "有泄露" : "未发现") : "—",
  };
}
