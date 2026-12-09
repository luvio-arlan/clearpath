import type { ProxyCatalog, ProxyGroup, ProxyNode } from "../types/engine.ts";
import type { SubscriptionLive, SubscriptionUserInfo } from "../types/subscription.ts";

export type DelayTone = "good" | "fair" | "slow" | "fail" | "unknown";
export type LineSort = "default" | "delay";

export const LINE_SORT_OPTIONS = [
  { id: "default", label: "默认", title: "按订阅原始顺序" },
  { id: "delay", label: "延迟", title: "最快的线路排在最前" },
] as const satisfies ReadonlyArray<{ id: LineSort; label: string; title: string }>;

const GROUP_COPY: Record<string, { title: string; hint: string }> = {
  "⚡ 自动测速": { title: "自动选择", hint: "持续测速，始终使用最快的线路" },
  "♻️ 故障转移": { title: "故障转移", hint: "首选线路不可用时自动切换下一条" },
  DIRECT: { title: "直连 (DIRECT)", hint: "该策略组命中的流量不经代理直接连接" },
};

const FLAG = /[\u{1F1E6}-\u{1F1FF}]{2}/gu;

export function stripFlag(name: string): string {
  return name.replace(FLAG, "").replace(/^[\s|·\-_]+/, "").trim() || name;
}

export function delayTone(ms: number | null | undefined): DelayTone {
  if (ms == null) return "unknown";
  if (ms <= 0) return "fail";
  return ms < 200 ? "good" : ms < 400 ? "fair" : "slow";
}

export function formatDelay(ms: number | null | undefined): string {
  if (ms == null) return "—";
  return ms <= 0 ? "超时" : `${Math.round(ms)}ms`;
}

export function groupCopy(name: string): { title: string; hint: string } {
  return GROUP_COPY[name] ?? { title: stripFlag(name), hint: "订阅自带的线路组" };
}

export interface LineSection {
  key: string;
  flag: string;
  region: string;
  nodes: ProxyNode[];
}

const delayKey = (n: ProxyNode) => (n.delayMs && n.delayMs > 0 ? n.delayMs : Number.MAX_SAFE_INTEGER);

export function catalogGroups(catalog: ProxyCatalog | null): ProxyGroup[] {
  if (!catalog?.connected) return [];
  if (catalog.groups && catalog.groups.length > 0) return catalog.groups;
  if (!catalog.group) return [];
  return [{ name: catalog.group, now: catalog.now, leaf: catalog.leaf, nodes: catalog.nodes }];
}

export function resolveActiveGroup(
  catalog: ProxyCatalog | null,
  selectedGroup: string | null
): ProxyGroup | null {
  const groups = catalogGroups(catalog);
  if (groups.length === 0) return null;
  return groups.find((g) => g.name === selectedGroup) ?? groups[0];
}

/** Auto/direct groups first, then nodes bucketed by region in first-seen order ("其他地区" last). */
export function buildSections(nodes: ProxyNode[], query: string, sort: LineSort) {
  const q = query.trim().toLowerCase();
  const match = (n: ProxyNode) => !q || n.name.toLowerCase().includes(q) || n.region.includes(q);
  const groups = nodes.filter((n) => (n.kind === "group" || n.kind === "direct") && !q);
  const sections = new Map<string, LineSection>();
  for (const node of nodes) {
    if (node.kind === "group" || node.kind === "direct" || !match(node)) continue;
    const key = node.region || "其他地区";
    const section = sections.get(key) ?? { key, flag: node.flag, region: key, nodes: [] };
    section.nodes.push(node);
    sections.set(key, section);
  }
  const list = [...sections.values()].sort((a, b) => Number(a.key === "其他地区") - Number(b.key === "其他地区"));
  if (sort === "delay") {
    for (const s of list) s.nodes.sort((a, b) => delayKey(a) - delayKey(b));
    list.sort((a, b) => delayKey(a.nodes[0]) - delayKey(b.nodes[0]));
  }
  return { groups, sections: list, total: list.reduce((n, s) => n + s.nodes.length, 0) };
}

export interface QuotaView {
  used: number;
  total: number;
  remaining: number;
  pct: number;
  expireDays: number | null;
}

export function describeQuota(info: SubscriptionUserInfo | null | undefined, now: number): QuotaView | null {
  if (!info || info.total <= 0) return null;
  const used = info.upload + info.download;
  const expireDays = info.expire ? Math.ceil((info.expire * 1000 - now) / 86_400_000) : null;
  return {
    used,
    total: info.total,
    remaining: Math.max(0, info.total - used),
    pct: Math.min(100, (used / info.total) * 100),
    expireDays,
  };
}

export function expireLabel(days: number | null): string {
  if (days == null) return "长期有效";
  if (days <= 0) return "已到期";
  return days === 1 ? "明天到期" : `${days} 天后到期`;
}

/** HUD header for hostless use: the real exit node, and how it was chosen. */
export function lineHeadline(live: SubscriptionLive): { flag: string; title: string; subtitle: string } {
  if (!live.mihomoConnected || !live.proxyName) {
    return { flag: "🌐", title: live.profileName || "我的订阅", subtitle: `${live.nodeCount} 条线路 · 开启接管后生效` };
  }
  const how = live.selected && live.selected !== live.proxyName ? groupCopy(live.selected).title : "手动选择";
  return { flag: live.proxyFlag, title: stripFlag(live.proxyName), subtitle: `${how} · ${live.profileName}` };
}
