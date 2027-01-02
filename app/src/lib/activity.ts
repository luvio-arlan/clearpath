import type { CloseTarget, KernelLogEntry, KernelLogLevel, LiveConnection } from "../types/activity.ts";
import { cleanLabel } from "./display.ts";
import { LIVE_GAP_MS } from "./trafficChart.ts";

export interface ConnRow extends LiveConnection {
  downBps: number | null;
  upBps: number | null;
}

export type ConnTone = "proxy" | "direct" | "reject" | "other";
export const ROUTE_LABEL = { proxy: "代理", direct: "直连", reject: "拦截", other: "其他" } as const;
export type ConnSort = "recent" | "speed" | "traffic";

const LOG_CAP = 1000;
const LOG_RANK: Record<KernelLogLevel, number> = { debug: 0, info: 1, warning: 2, error: 3 };

function outboundTone(name: string): ConnTone {
  const leaf = name.trim().toUpperCase();
  if (leaf === "DIRECT" || leaf === "DIRECT-V4") return "direct";
  if (leaf === "REJECT" || leaf === "REJECT-DROP") return "reject";
  if (!leaf || leaf === "PASS" || leaf === "COMPATIBLE") return "other";
  return "proxy";
}

export function connTone(chains: readonly string[]): ConnTone {
  return outboundTone(chains[0] ?? "");
}

function sameDetails(a: LiveConnection, b: LiveConnection) {
  if (a.chains.length !== b.chains.length) return false;
  for (let i = 0; i < a.chains.length; i++) if (a.chains[i] !== b.chains[i]) return false;
  return (
    a.host === b.host &&
    a.port === b.port &&
    a.process === b.process &&
    a.network === b.network &&
    a.inbound === b.inbound &&
    a.rule === b.rule &&
    a.rulePayload === b.rulePayload
  );
}

/** 内核只给累计字节：按 id 对比上一拍得出每条连接的实时速率。 */
export function withSpeeds(prev: readonly ConnRow[], next: readonly LiveConnection[], dtMs: number): ConnRow[] {
  const valid = dtMs > 0 && dtMs <= LIVE_GAP_MS && prev.length > 0;
  let before: Map<string, ConnRow> | undefined;
  const secs = dtMs / 1000;
  return next.map((c, index) => {
    // 大批连接顺序不变时免建索引，一旦增删或乱序仍按完整 ID 和开始时间核对。
    let p = valid ? prev[index] : undefined;
    if (valid && p?.id !== c.id) {
      if (!before) {
        before = new Map();
        for (const row of prev) before.set(row.id, row);
      }
      p = before.get(c.id);
    }
    let downBps: number | null = null;
    let upBps: number | null = null;
    if (p && p.startMs === c.startMs) {
      if (p.downBps === 0 && p.upBps === 0 && c.download === p.download && c.upload === p.upload && sameDetails(c, p)) return p;
      if (c.download >= p.download) downBps = (c.download - p.download) / secs;
      if (c.upload >= p.upload) upBps = (c.upload - p.upload) / secs;
    }
    return {
      id: c.id,
      host: c.host,
      port: c.port,
      network: c.network,
      inbound: c.inbound,
      process: c.process,
      rule: c.rule,
      rulePayload: c.rulePayload,
      chains: c.chains,
      upload: c.upload,
      download: c.download,
      startMs: c.startMs,
      downBps,
      upBps,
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

function searchTerms(query: string) {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function connectionTerm(q: string) {
  const matches = (field: string) => field.toLowerCase().includes(q);
  const route = Object.values(ROUTE_LABEL).some((label) => label.includes(q));
  const formattedRule = q.includes("(") || q.includes(")") || "兜底规则".includes(q) || "未匹配规则".includes(q);
  const endpoint = q.includes(":");
  return (r: ConnRow) =>
    matches(r.host) ||
    matches(r.port) ||
    matches(r.process) ||
    matches(r.network) ||
    matches(r.rule) ||
    matches(r.rulePayload) ||
    matches(r.inbound) ||
    r.chains.some(matches) ||
    (endpoint && matches(connectionAddress(r))) ||
    (formattedRule && matches(ruleText(r))) ||
    (route && ROUTE_LABEL[connTone(r.chains)].includes(q));
}

export function connectionAddress(row: Pick<LiveConnection, "host" | "port">): string {
  const host = row.host || "未知目标";
  if (!row.port) return host;
  return host.includes(":") && !host.startsWith("[") ? `[${host}]:${row.port}` : `${host}:${row.port}`;
}

export function filterConnections(rows: readonly ConnRow[], query: string, tone: ConnTone | null, process: string | null = null): ConnRow[] {
  const terms = searchTerms(query).map(connectionTerm);
  return rows.filter((r) => {
    if (process !== null && r.process.trim() !== process) return false;
    if (tone && connTone(r.chains) !== tone) return false;
    for (const match of terms) if (!match(r)) return false;
    return true;
  });
}

export type ClosePlan = { scope: "all" } | { scope: "matches"; targets: CloseTarget[] };

export function planDisconnect(matches: readonly ConnRow[], filtered: boolean): ClosePlan | null {
  if (!matches.length) return null;
  return filtered ? { scope: "matches", targets: matches.map(({ id, startMs }) => ({ id, startMs })) } : { scope: "all" };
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
  const processes = new Map<string, SortFields & { count: number; proxy: number; direct: number; reject: number }>();
  for (const r of rows) {
    const id = r.process.trim();
    let group = processes.get(id);
    if (!group) {
      group = { id, count: 0, proxy: 0, direct: 0, reject: 0, downBps: null, upBps: null, download: 0, upload: 0, startMs: 0 };
      processes.set(id, group);
    }
    group.count++;
    const tone = connTone(r.chains);
    if (tone !== "other") group[tone]++;
    group.startMs = Math.max(group.startMs, r.startMs);
    addRates(group, r);
    group.download += r.download;
    group.upload += r.upload;
  }
  return Array.from(processes.values());
}

export function summarizeConnections(rows: readonly ConnRow[]) {
  const rates: Pick<ConnRow, "downBps" | "upBps"> = { downBps: null, upBps: null };
  const out = { total: rows.length, proxy: 0, direct: 0, reject: 0, other: 0, ...rates };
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
  const terms = searchTerms(query);
  const min = LOG_RANK[level];
  return entries.filter((e) => {
    if ((LOG_RANK[e.level] ?? 1) < min) return false;
    if (!terms.length) return true;
    const text = e.message.toLowerCase();
    return terms.every((term) => text.includes(term));
  });
}

export function formatClock(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
