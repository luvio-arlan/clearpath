import type { ClientQuota, NodeConfig, XuiStatus } from "../types/telemetry";
import { billingCycleElapsedMs } from "./format.ts";

const GIB = 1024 ** 3;

export type QuotaSource = "xui" | "vnstat" | "nic";

export interface QuotaSummary {
  usedBytes: number;
  totalBytes: number;
  ownerLabel: string | null;
  source: QuotaSource;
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
  const ownerLabel = clients.length === 1 ? clients[0].email : null;

  if (clientUsed > 0 || !xui) {
    return { usedBytes: clientUsed, totalBytes, ownerLabel, source: "xui" };
  }

  // Route B landing nodes forward via sing-box/HY2 rather than 3x-ui inbounds, so clientStats stay 0.
  const vnstatBytes = Math.max(0, xui.hostMonthlyBytes ?? 0);
  const nicBytes = Math.max(0, (xui.netSentTotal ?? 0) + (xui.netRecvTotal ?? 0));
  const bootWithinCycle =
    xui.uptimeSecs > 0 && xui.uptimeSecs * 1000 <= billingCycleElapsedMs(node.resetDay, now);

  if (vnstatBytes > 0) {
    return {
      usedBytes: bootWithinCycle ? Math.max(vnstatBytes, nicBytes) : vnstatBytes,
      totalBytes,
      ownerLabel: null,
      source: "vnstat",
    };
  }
  if (nicBytes > 0) {
    return { usedBytes: nicBytes, totalBytes, ownerLabel: null, source: "nic" };
  }
  return { usedBytes: 0, totalBytes, ownerLabel, source: "xui" };
}

export function clientTotalBytes(node: NodeConfig, client: ClientQuota): number {
  return client.totalBytes > 0 ? client.totalBytes : node.monthlyTotalGb * GIB;
}
