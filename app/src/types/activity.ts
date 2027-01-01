/** Mihomo 实时连接；chains 为内核原序（出站节点在前、命中的策略组在后）。 */
export interface LiveConnection {
  id: string;
  host: string;
  port: string;
  network: string;
  inbound: string;
  process: string;
  rule: string;
  rulePayload: string;
  chains: string[];
  upload: number;
  download: number;
  startMs: number;
}

export type CloseTarget = Pick<LiveConnection, "id" | "startMs">;

export interface CloseReport {
  confirmed: number;
  skipped: number;
  failed: number;
}

export interface ConnectionsSnapshot {
  uploadTotal: number;
  downloadTotal: number;
  connections: LiveConnection[];
}

export type KernelLogLevel = "debug" | "info" | "warning" | "error";

export interface KernelLogEntry {
  seq: number;
  ts: number;
  level: KernelLogLevel;
  message: string;
}

export interface KernelLogBatch {
  connected: boolean;
  entries: KernelLogEntry[];
}
