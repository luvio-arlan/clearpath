import type { KernelLogEntry, KernelLogLevel, LiveConnection } from "../types/activity.ts";
import { cleanLabel } from "./display.ts";
import { LIVE_GAP_MS } from "./trafficChart.ts";

export interface ConnRow extends LiveConnection {
  downBps: number | null;
  upBps: number | null;
}

export type ConnTone = "proxy" | "direct" | "reject";
export type ConnSort = "recent" | "speed" | "traffic";

const LOG_CAP = 1000;
const PAGE_SIZE = 100;
const LOG_RANK: Record<KernelLogLevel, number> = { debug: 0, info: 1, warning: 2, error: 3 };

export function activityPage(count: number, requested: number) {
  const page = Math.max(0, Math.min(requested, Math.ceil(count / PAGE_SIZE) - 1));
  const start = page * PAGE_SIZE;
  return { page, start, end: Math.min(count, start + PAGE_SIZE) };
}

function outboundTone(name: string): ConnTone {
  const leaf = name.trim().toUpperCase();
  if (leaf === "DIRECT" || leaf === "DIRECT-V4") return "direct";
  if (leaf === "REJECT" || leaf === "REJECT-DROP") return "reject";
  return "proxy";
}

export function connTone(chains: readonly string[]): ConnTone {
  return outboundTone(chains[0] ?? "");
}

/** 内核只给累计字节：按 id 对比上一拍得出每条连接的实时速率。 */
export function withSpeeds(prev: readonly ConnRow[], next: readonly LiveConnection[], dtMs: number): ConnRow[] {
  const before = new Map<string, ConnRow>();
  if (dtMs > 0 && dtMs <= LIVE_GAP_MS) for (const row of prev) before.set(row.id, row);
  const secs = dtMs / 1000;
  return next.map((c) => {
    const p = before.get(c.id);
    if (!p || p.startMs !== c.startMs) return { ...c, downBps: null, upBps: null };
    return {
      ...c,
      downBps: c.download >= p.download ? (c.download - p.download) / secs : null,
      upBps: c.upload >= p.upload ? (c.upload - p.upload) / secs : null,
    };
  });
}

/** Mihomo 原序为「节点 ← 组」，展示时倒过来读作「组 → 节点」，并剥掉表情。 */
export function routePath(chains: readonly string[]): string {
  return [...chains]
    .reverse()
    .map((c) => {
      const tone = outboundTone(c);
      return tone === "direct" ? "直连" : tone === "reject" ? "拦截" : cleanLabel(c);
    })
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
  const routeFilter = "直连".includes(q) ? "direct" : "拦截".includes(q) ? "reject" : "代理".includes(q) ? "proxy" : null;
  const formattedRule = q.includes("(") || q.includes(")") || "兜底规则".includes(q) || "未匹配规则".includes(q);
  return rows.filter((r) => {
    if (tone && connTone(r.chains) !== tone) return false;
    if (!q) return true;
    return (
      matches(r.host) ||
      matches(r.port) ||
      matches(r.process) ||
      matches(r.network) ||
      matches(r.rule) ||
      matches(r.rulePayload) ||
      matches(r.inbound) ||
      r.chains.some(matches) ||
      (formattedRule && matches(ruleText(r))) ||
      (routeFilter !== null && connTone(r.chains) === routeFilter)
    );
  });
}

type SortFields = Pick<ConnRow, "id" | "startMs" | "downBps" | "upBps" | "download" | "upload">;
export function sortConnections<T extends SortFields>(rows: readonly T[], sort: ConnSort): T[] {
  const key = (r: T) => (sort === "speed" ? (r.downBps ?? 0) + (r.upBps ?? 0) : sort === "traffic" ? r.download + r.upload : 0);
  return [...rows].sort((a, b) => key(b) - key(a) || b.startMs - a.startMs || a.id.localeCompare(b.id));
}

function addRates(target: Pick<ConnRow, "downBps" | "upBps">, row: ConnRow) {
  if (row.downBps !== null) target.downBps = (target.downBps ?? 0) + row.downBps;
  if (row.upBps !== null) target.upBps = (target.upBps ?? 0) + row.upBps;
}

export function groupByProcess(rows: readonly ConnRow[]) {
  const processes = new Map<string, SortFields & { count: number; proxy: number; direct: number }>();
  for (const r of rows) {
    const id = r.process.trim();
    let group = processes.get(id);
    if (!group) {
      group = { id, count: 0, proxy: 0, direct: 0, downBps: null, upBps: null, download: 0, upload: 0, startMs: 0 };
      processes.set(id, group);
    }
    group.count++;
    const tone = connTone(r.chains);
    if (tone !== "reject") group[tone]++;
    group.startMs = Math.max(group.startMs, r.startMs);
    addRates(group, r);
    group.download += r.download;
    group.upload += r.upload;
  }
  return Array.from(processes.values());
}

export function summarizeConnections(rows: readonly ConnRow[]) {
  const rates: Pick<ConnRow, "downBps" | "upBps"> = { downBps: null, upBps: null };
  const out = { total: rows.length, proxy: 0, direct: 0, reject: 0, ...rates };
  for (const r of rows) {
    out[connTone(r.chains)] += 1;
    addRates(out, r);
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
