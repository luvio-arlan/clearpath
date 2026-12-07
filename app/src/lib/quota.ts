import type { ClientQuota, NodeConfig, XuiStatus } from "../types/telemetry";
import { billingCycleElapsedMs } from "./format.ts";

const GIB = 1024 ** 3;

export type QuotaSource = "xui" | "vnstat" | "nic";

export interface QuotaSummary {
  usedBytes: number;
  totalBytes: number;
  ownerLabel: string | null;
  source: QuotaSource;
  resetDay: number;
  canForecast: boolean;
}

type HostTrafficInput = Pick<
  XuiStatus,
  "netSentTotal" | "netRecvTotal" | "hostMonthlyBytes" | "uptimeSecs"
>;

export function summarizeQuota(
  node: NodeConfig,
  clients: ClientQuota[],
  xui?: HostTrafficInput | null,
  now: Date = new Date()
): QuotaSummary {
  const clientUsed = clients.reduce((acc, c) => acc + c.upBytes + c.downBytes, 0);
  const nodeTotal = node.monthlyTotalGb * GIB;
  const totalBytes =
    clients.length === 1 && clients[0].totalBytes > 0 ? clients[0].totalBytes : nodeTotal;
  const client = clients.length === 1 ? clients[0] : null;
  const ownerLabel = client?.email ?? null;
  const clientQuota = {
    totalBytes, ownerLabel, source: "xui" as const,
    resetDay: client && client.resetDay > 0 ? client.resetDay : node.resetDay,
    canForecast: true,
  };

  if (clientUsed > 0 || !xui) {
    return { ...clientQuota, usedBytes: clientUsed };
  }

  const vnstatBytes = Math.max(0, xui.hostMonthlyBytes ?? 0);
  const nicBytes = Math.max(0, (xui.netSentTotal ?? 0) + (xui.netRecvTotal ?? 0));
  const bootWithinCycle =
    xui.uptimeSecs > 0 && xui.uptimeSecs * 1000 <= billingCycleElapsedMs(node.resetDay, now);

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
  return client.totalBytes > 0 ? client.totalBytes : node.monthlyTotalGb * GIB;
}
