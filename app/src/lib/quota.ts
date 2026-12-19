import type { ClientQuota, NodeConfig, XuiStatus } from "../types/telemetry";
import { billingCycleElapsedMs } from "./format.ts";

/** 节点月流量按十进制 GB 计（与 VPS 商家口径一致）。 */
const GB = 1e9;

type QuotaSource = "xui" | "vnstat" | "nic";

interface QuotaSummary {
  usedBytes: number;
  totalBytes: number;
  ownerLabel: string | null;
  source: QuotaSource;
  resetDay: number;
  canForecast: boolean;
}

type HostTrafficInput = Pick<XuiStatus, "netSentTotal" | "netRecvTotal" | "hostMonthlyBytes" | "uptimeSecs">;

export function summarizeQuota(node: NodeConfig, clients: ClientQuota[], xui?: HostTrafficInput | null, now: Date = new Date()): QuotaSummary {
  const clientUsed = clients.reduce((acc, c) => acc + c.upBytes + c.downBytes, 0);
  const nodeTotal = node.monthlyTotalGb * GB;
  const client = clients.length === 1 ? (clients[0] ?? null) : null;
  const totalBytes = client && client.totalBytes > 0 ? client.totalBytes : nodeTotal;
  const ownerLabel = client?.email ?? null;
  const clientQuota = {
    totalBytes,
    ownerLabel,
    source: "xui" as const,
    resetDay: client && client.resetDay > 0 ? client.resetDay : node.resetDay,
    canForecast: true,
  };

  if (clientUsed > 0 || !xui) {
    return { ...clientQuota, usedBytes: clientUsed };
  }

  const vnstatBytes = Math.max(0, xui.hostMonthlyBytes ?? 0);
  const nicBytes = Math.max(0, (xui.netSentTotal ?? 0) + (xui.netRecvTotal ?? 0));
  const bootWithinCycle = xui.uptimeSecs > 0 && xui.uptimeSecs * 1000 <= billingCycleElapsedMs(node.resetDay, now);

  const hostQuota = { totalBytes: nodeTotal, ownerLabel: null, resetDay: node.resetDay };
  if (vnstatBytes > 0) {
    return {
      ...hostQuota,
      usedBytes: bootWithinCycle ? Math.max(vnstatBytes, nicBytes) : vnstatBytes,
      source: "vnstat",
      canForecast: true,
    };
  }
  if (nicBytes > 0) {
    return { ...hostQuota, usedBytes: nicBytes, source: "nic", canForecast: false };
  }
  return { ...clientQuota, usedBytes: 0 };
}

export function clientTotalBytes(node: NodeConfig, client: ClientQuota): number {
  return client.totalBytes > 0 ? client.totalBytes : node.monthlyTotalGb * GB;
}

export function isClientLinkCurrent(clients: ClientQuota[], qr: { owner: string; url: string }): boolean {
  return clients.some((client) => client.enable && client.email === qr.owner && client.subUrl?.trim() === qr.url);
}

/** 只展示服务来源和长 ID 的尾号。短 ID、查询、片段和无法解析的输入一律隐藏。 */
export function maskSubscriptionUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "••••";
    const tail = parsed.pathname.replace(/\/+$/, "").split("/").pop() ?? "";
    return `${parsed.origin}/••••${tail.length > 8 ? tail.slice(-4) : ""}`;
  } catch {
    return "••••";
  }
}
