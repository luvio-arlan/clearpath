import type { KernelLogEntry, KernelLogLevel, LiveConnection } from "../types/activity.ts";
import { cleanLabel } from "./display.ts";

export interface ConnRow extends LiveConnection {
  downBps: number;
  upBps: number;
}

export type ConnTone = "proxy" | "direct" | "reject";
export type ConnSort = "recent" | "speed" | "traffic";

const LOG_CAP = 1000;
const LOG_RANK: Record<KernelLogLevel, number> = { debug: 0, info: 1, warning: 2, error: 3 };

export function connTone(chains: readonly string[]): ConnTone {
  const leaf = (chains[0] ?? "").toUpperCase();
  if (leaf === "DIRECT") return "direct";
  if (leaf.startsWith("REJECT")) return "reject";
  return "proxy";
}

/** 内核只给累计字节：按 id 对比上一拍得出每条连接的实时速率。 */
export function withSpeeds(prev: readonly ConnRow[], next: readonly LiveConnection[], dtMs: number): ConnRow[] {
  const before = new Map<string, ConnRow>();
  if (dtMs > 0) for (const row of prev) before.set(row.id, row);
  const secs = dtMs > 0 ? dtMs / 1000 : 0;
  return next.map((c) => {
    const p = before.get(c.id);
    if (!p || p.startMs !== c.startMs) return { ...c, downBps: 0, upBps: 0 };
    return { ...c, downBps: Math.max(0, (c.download - p.download) / secs), upBps: Math.max(0, (c.upload - p.upload) / secs) };
  });
}

/** Mihomo 原序为「节点 ← 组」，展示时倒过来读作「组 → 节点」，并剥掉表情。 */
export function routePath(chains: readonly string[]): string {
  const tone = connTone(chains);
  if (tone === "direct" && chains.length <= 1) return "直连";
  if (tone === "reject" && chains.length <= 1) return "拦截";
  return [...chains]
    .reverse()
    .map((c) => (c.toUpperCase() === "DIRECT" ? "直连" : c.toUpperCase().startsWith("REJECT") ? "拦截" : cleanLabel(c)))
    .join(" → ");
}

export function ruleText(c: Pick<LiveConnection, "rule" | "rulePayload">): string {
  if (!c.rule) return "未匹配规则";
  if (c.rule.toUpperCase() === "MATCH") return "兜底规则";
  return c.rulePayload ? `${c.rule}(${c.rulePayload})` : c.rule;
}

export function filterConnections(rows: readonly ConnRow[], query: string, tone: ConnTone | null): ConnRow[] {
  const q = query.trim().toLowerCase();
  const matches = (field: string) => field.toLowerCase().includes(q);
  return rows.filter((r) => {
    if (tone && connTone(r.chains) !== tone) return false;
    if (!q) return true;
    return (
      matches(r.host) || matches(r.port) || matches(r.process) || matches(r.rule) || matches(r.rulePayload) || matches(r.inbound) || r.chains.some(matches)
    );
  });
}

type SortFields = Pick<ConnRow, "id" | "startMs" | "downBps" | "upBps" | "download" | "upload">;
export function sortConnections<T extends SortFields>(rows: readonly T[], sort: ConnSort): T[] {
  const key = (r: T) => (sort === "speed" ? r.downBps + r.upBps : sort === "traffic" ? r.download + r.upload : 0);
  return [...rows].sort((a, b) => key(b) - key(a) || b.startMs - a.startMs || a.id.localeCompare(b.id));
}

export function groupByProcess(rows: readonly ConnRow[]) {
  const processes = new Map<string, SortFields & { count: number; proxy: number; direct: number }>();
  for (const r of rows) {
    const id = r.process.trim();
    let group = processes.get(id);
    if (!group) {
      group = { id, count: 0, proxy: 0, direct: 0, downBps: 0, upBps: 0, download: 0, upload: 0, startMs: 0 };
      processes.set(id, group);
    }
    group.count++;
    const tone = connTone(r.chains);
    if (tone !== "reject") group[tone]++;
    group.startMs = Math.max(group.startMs, r.startMs);
    group.downBps += r.downBps;
    group.upBps += r.upBps;
    group.download += r.download;
    group.upload += r.upload;
  }
  return Array.from(processes.values());
}

export function summarizeConnections(rows: readonly ConnRow[]) {
  const out = { total: rows.length, proxy: 0, direct: 0, reject: 0, downBps: 0, upBps: 0 };
  for (const r of rows) {
    out[connTone(r.chains)] += 1;
    out.downBps += r.downBps;
    out.upBps += r.upBps;
  }
  return out;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 1000) return "刚刚";
  const s = Math.floor(ms / 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${pad(s % 60)}s`;
  if (s < 86400) return `${Math.floor(s / 3600)}h${pad(Math.floor((s % 3600) / 60))}m`;
  return `${Math.floor(s / 86400)}d${Math.floor((s % 86400) / 3600)}h`;
}

export function mergeLogs(buffer: readonly KernelLogEntry[], incoming: readonly KernelLogEntry[], cap = LOG_CAP): KernelLogEntry[] {
  const last = buffer[buffer.length - 1]?.seq ?? 0;
  const fresh = incoming.filter((e) => e.seq > last);
  if (fresh.length === 0) return buffer as KernelLogEntry[];
  const merged = [...buffer, ...fresh];
  return merged.length > cap ? merged.slice(merged.length - cap) : merged;
}

export function filterLogs(entries: readonly KernelLogEntry[], query: string, level: KernelLogLevel): KernelLogEntry[] {
  const q = query.trim().toLowerCase();
  const min = LOG_RANK[level];
  return entries.filter((e) => (LOG_RANK[e.level] ?? 1) >= min && (!q || e.message.toLowerCase().includes(q)));
}

export function formatClock(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
