import type { ClientQuota, NodeConfig } from "../types/telemetry";

const GIB = 1024 ** 3;

interface QuotaSummary {
  usedBytes: number;
  totalBytes: number;
  ownerLabel: string | null;
}

export function summarizeQuota(node: NodeConfig, clients: ClientQuota[]): QuotaSummary {
  const usedBytes = clients.reduce((acc, c) => acc + c.upBytes + c.downBytes, 0);
  const nodeTotal = node.monthlyTotalGb * GIB;
  if (clients.length === 1) {
    const only = clients[0];
    return {
      usedBytes,
      totalBytes: only.totalBytes > 0 ? only.totalBytes : nodeTotal,
      ownerLabel: only.email,
    };
  }
  return { usedBytes, totalBytes: nodeTotal, ownerLabel: null };
}

export function clientTotalBytes(node: NodeConfig, client: ClientQuota): number {
  return client.totalBytes > 0 ? client.totalBytes : node.monthlyTotalGb * GIB;
}
