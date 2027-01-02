import type { NodeConfig, PanelTransport, RttMethod } from "../types/telemetry";

export function formatSpeed(bytesPerSec: number): { value: string; unit: string } {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) {
    return { value: "0.0", unit: "KB/s" };
  }
  const gb = bytesPerSec / (1024 * 1024 * 1024);
  const mb = bytesPerSec / (1024 * 1024);
  if (mb >= 1023.5) return { value: gb.toFixed(2), unit: "GB/s" };
  const kb = bytesPerSec / 1024;
  if (kb >= 1023.5) return { value: mb.toFixed(mb >= 100 ? 0 : mb >= 10 ? 1 : 2), unit: "MB/s" };
  return { value: kb >= 10 ? kb.toFixed(0) : kb.toFixed(1), unit: "KB/s" };
}

export function formatSpeedInline(bytesPerSec: number): string {
  const { value, unit } = formatSpeed(bytesPerSec);
  return `${value} ${unit}`;
}

function scaleBytes(bytes: number, base: 1000 | 1024): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let val = bytes;
  while (val >= base && idx < units.length - 1) {
    val /= base;
    idx++;
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

/** 流量与配额：十进制（1 GB = 10⁹ 字节），与 VPS 商家计费口径一致。 */
export function formatBytes(bytes: number): string {
  return scaleBytes(bytes, 1000);
}

/** 内存、Swap、磁盘等硬件容量沿用二进制口径。 */
export function formatBinaryBytes(bytes: number): string {
  return scaleBytes(bytes, 1024);
}

export function formatUptime(secs: number): string {
  if (!secs || secs <= 0) return "--";
  const days = Math.floor(secs / 86400);
  const hours = Math.floor((secs % 86400) / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

const DAY_MS = 86_400_000;

function resetDateFor(year: number, month: number, resetDay: number): Date {
  const day = Math.max(1, Math.min(31, Math.round(resetDay) || 1));
  const lastDay = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(day, lastDay));
}

function billingCycle(resetDay: number, now: Date = new Date()): { start: Date; end: Date } {
  const y = now.getFullYear();
  const m = now.getMonth();
  const thisMonth = resetDateFor(y, m, resetDay);
  return now >= thisMonth ? { start: thisMonth, end: resetDateFor(y, m + 1, resetDay) } : { start: resetDateFor(y, m - 1, resetDay), end: thisMonth };
}

export function billingCycleElapsedMs(resetDay: number, now: Date = new Date()): number {
  const { start } = billingCycle(resetDay, now);
  return Math.max(0, now.getTime() - start.getTime());
}

export function daysUntilReset(resetDay: number, now: Date = new Date()): number {
  const { end } = billingCycle(resetDay, now);
  const calendarTime = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.max(1, (calendarTime(end) - calendarTime(now)) / DAY_MS);
}

export function forecastCycleUsage(
  usedBytes: number,
  totalBytes: number,
  resetDay: number,
  now: Date = new Date(),
): {
  projectedBytes: number;
  willExceed: boolean;
  pct: number;
} {
  const { start, end } = billingCycle(resetDay, now);
  const elapsedMs = Math.max(DAY_MS, now.getTime() - start.getTime());
  const projectedBytes = (usedBytes / elapsedMs) * (end.getTime() - start.getTime());
  const pct = totalBytes > 0 ? Math.min(100, (usedBytes / totalBytes) * 100) : 0;
  return {
    projectedBytes,
    willExceed: totalBytes > 0 && projectedBytes > totalBytes,
    pct,
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** 与文字一起计算下一次变化时间，避免按分钟重绘小时或天数。 */
export function relativeAge(ms: number) {
  if (!Number.isFinite(ms)) return { text: "—", next: null };
  if (ms < 60_000) return { text: "刚刚", next: Math.min(DAY_MS, 60_000 - ms) };
  const unit = ms < 3_600_000 ? 60_000 : ms < DAY_MS ? 3_600_000 : DAY_MS;
  const label = unit === 60_000 ? "分钟" : unit === DAY_MS ? "天" : "小时";
  return { text: `${Math.floor(ms / unit)} ${label}前`, next: unit - (ms % unit) };
}

export function formatCheckedAt(iso?: string | null, now: Date = new Date()): { label: string; relative: string; full: string } | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;

  const y = date.getFullYear();
  const m = pad2(date.getMonth() + 1);
  const d = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const mm = pad2(date.getMinutes());
  const ss = pad2(date.getSeconds());
  const hm = `${hh}:${mm}`;
  const full = `${y}-${m}-${d} ${hh}:${mm}:${ss}`;

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetStart = new Date(y, date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((todayStart - targetStart) / DAY_MS);

  let label: string;
  if (dayDiff === 0) {
    label = `今天 ${hm}`;
  } else if (dayDiff === 1) {
    label = `昨天 ${hm}`;
  } else if (y === now.getFullYear()) {
    label = `${m}-${d} ${hm}`;
  } else {
    label = `${y}-${m}-${d} ${hm}`;
  }

  const relative = relativeAge(now.getTime() - date.getTime()).text;
  return { label, relative, full };
}

const RTT_METHOD_INFO: Record<RttMethod, { label: string; detail: string }> = {
  "uplink-tcp": { label: "TCP 握手", detail: "绑定物理网卡直测 TCP 握手 RTT，绕过本机 TUN 虚拟网卡" },
  tcp: { label: "TCP 握手", detail: "直接测量 TCP 握手 RTT（未能绑定物理网卡）" },
  "http-head": { label: "HTTP 往返", detail: "检测到 TUN 抢答握手，改用面板 HTTP 保活往返测量（含服务端处理时间，略高于纯网络 RTT）" },
  "ssh-banner": { label: "SSH 估算", detail: "落地机未开放 HTTP，按 SSH 横幅到达时间折半估算（受 sshd 反查等配置影响）" },
};

export function describeRttMethod(method?: RttMethod | null): { label: string; detail: string } {
  return (method && RTT_METHOD_INFO[method]) || { label: "链路", detail: "等待首个延迟样本" };
}

interface PanelTransportInfo {
  label: string;
  secure: boolean;
  hint: string;
}

export function describePanelTransport(transport: PanelTransport | "" | undefined): PanelTransportInfo | null {
  switch (transport) {
    case "ssh-tunnel":
      return { label: "SSH 加密隧道", secure: true, hint: "Token / 密码经 SSH 加密传输，从不明文出网" };
    case "tls":
      return { label: "HTTPS", secure: true, hint: "面板 API 经 TLS 加密" };
    case "paused":
      return {
        label: "隧道重连中",
        secure: true,
        hint: "SSH 隧道暂时中断：为防 Token 明文泄露已暂停面板 API，恢复后自动继续",
      };
    case "plaintext":
      return {
        label: "明文 HTTP",
        secure: false,
        hint: "面板 Token 以明文跨公网传输：请按 Stage 3 配置 SSH 体检私钥以自动启用加密隧道",
      };
    default:
      return null;
  }
}

type NodeLabel = Pick<NodeConfig, "city" | "ispTag" | "host">;
type CityCounts = Map<string, { total: number; tags: Map<string, number> }>;

export function buildNodeSwitchLabelMap(nodes: readonly NodeLabel[]): CityCounts {
  const counts: CityCounts = new Map();
  for (const node of nodes) {
    const city = node.city.trim();
    const tag = node.ispTag.trim();
    const group = counts.get(city) ?? { total: 0, tags: new Map<string, number>() };
    group.total++;
    group.tags.set(tag, (group.tags.get(tag) ?? 0) + 1);
    counts.set(city, group);
  }
  return counts;
}

export function formatNodeSwitchLabel(node: NodeLabel, counts: CityCounts): string {
  const city = node.city.trim();
  if (!city) return node.host;
  const group = counts.get(city);
  if (!group || group.total <= 1) return city;
  const tag = node.ispTag.trim();
  if (tag && tag !== city && group.tags.get(tag) === 1) {
    return `${city} · ${tag}`;
  }
  return `${city} · ${node.host}`;
}
