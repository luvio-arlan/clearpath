import type { ProxyCatalog, ProxyGroup, ProxyNode } from "../types/engine.ts";
import type { SubscriptionLive, SubscriptionUserInfo } from "../types/subscription.ts";
import { cleanLabel, flagToCc, groupIntent, type GroupIntent } from "./display.ts";

export type LineSort = "default" | "delay";

export const LINE_SORT_OPTIONS = [
  { id: "default", label: "默认", title: "按订阅原始顺序" },
  { id: "delay", label: "延迟", title: "最快的线路排在最前" },
] as const satisfies ReadonlyArray<{ id: LineSort; label: string; title: string }>;

const INTENT_HINT: Partial<Record<GroupIntent, string>> = {
  auto: "优先低延迟",
  fallback: "断线自动切换",
  balance: "在多条线路间分摊连接",
  direct: "不经代理，直接连接",
  reject: "命中的连接会被拦截",
};

export const stripFlag = cleanLabel;

export function formatDelay(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  return ms <= 0 ? "超时" : `${Math.round(ms)}ms`;
}

export function groupCopy(name: string): { title: string; hint: string; intent: GroupIntent } {
  const intent = groupIntent(name);
  const title = name === "DIRECT" ? "直连" : name === "REJECT" ? "拦截" : intent === "auto" && /测速/.test(name) ? "自动选择" : cleanLabel(name);
  return { title, hint: INTENT_HINT[intent] ?? "订阅自带的策略组", intent };
}

interface LineSection {
  key: string;
  cc: string | null;
  region: string;
  nodes: ProxyNode[];
}

const delayKey = (n: ProxyNode | undefined) => (n?.delayMs && n.delayMs > 0 ? n.delayMs : Number.MAX_SAFE_INTEGER);

export function catalogGroups(catalog: ProxyCatalog | null): ProxyGroup[] {
  if (!catalog?.connected) return [];
  if (catalog.groups && catalog.groups.length > 0) return catalog.groups;
  if (!catalog.group) return [];
  return [{ name: catalog.group, now: catalog.now, leaf: catalog.leaf, nodes: catalog.nodes ?? [] }];
}

export function resolveActiveGroup(catalog: ProxyCatalog | null, selectedGroup: string | null): ProxyGroup | null {
  const groups = catalogGroups(catalog);
  if (groups.length === 0) return null;
  return groups.find((g) => g.name === selectedGroup) ?? groups[0] ?? null;
}

/** 当前实际出站叶子线路的实测延迟：在所有策略组里按名字找第一条非组节点。 */
export function leafDelay(catalog: ProxyCatalog | null, live?: SubscriptionLive | null): number | null {
  if (!catalog?.connected || !catalog.leaf) return null;
  if (live?.mihomoConnected && live.proxyName === catalog.leaf) return live.delayMs ?? null;
  const groups = catalog.nodes ? [{ nodes: catalog.nodes }, ...(catalog.groups ?? [])] : (catalog.groups ?? []);
  for (const g of groups) {
    const hit = g.nodes.find((n) => n.name === catalog.leaf && n.kind !== "group" && n.kind !== "direct");
    if (hit) return hit.delayMs != null && hit.delayMs > 0 ? hit.delayMs : null;
  }
  return null;
}

export function visibleSections(sections: LineSection[], top: number, height: number, row: number, gap: number) {
  let offset = 0;
  const visible = [];
  for (const section of sections) {
    const start = offset;
    const step = row + 2;
    offset += 24 + section.nodes.length * step + gap;
    if (offset < top - 400 || start > top + height + 400) continue;
    const first = Math.max(0, Math.floor((top - start - 400 - 26) / step));
    const end = Math.ceil((top + height + 400 - start - 26) / step);
    visible.push({ section, start, first, nodes: section.nodes.slice(first, Math.max(0, end)) });
  }
  return { visible, height: Math.max(0, offset - gap) };
}

/** 虚拟列表里某条线路相对地区区块顶部的偏移，与 visibleSections 的行高口径一致；不在列表中返回 null。 */
export function lineOffset(sections: LineSection[], name: string, row: number, gap: number): number | null {
  let offset = 0;
  for (const section of sections) {
    const index = section.nodes.findIndex((n) => n.name === name);
    if (index >= 0) return offset + 26 + index * (row + 2);
    offset += 24 + section.nodes.length * (row + 2) + gap;
  }
  return null;
}

/** 键盘浏览顺序：先策略、后各地区线路，与画面从上到下一致。 */
export function lineOrder(view: { groups: ProxyNode[]; sections: LineSection[] }): string[] {
  return [...view.groups, ...view.sections.flatMap((s) => s.nodes)].map((n) => n.name);
}

/** 方向键在首尾停住，不循环；Home / End 直达两端。非导航键返回 null。 */
export function stepLine(key: string, index: number, count: number): number | null {
  if (count < 1) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowDown") return Math.min(count - 1, index + 1);
  if (key === "ArrowUp") return Math.max(0, index - 1);
  return null;
}

export function buildSections(nodes: ProxyNode[], query: string, sort: LineSort) {
  const q = query.trim().toLowerCase();
  const match = (n: ProxyNode) => !q || n.name.toLowerCase().includes(q) || n.region.toLowerCase().includes(q);
  const groups: ProxyNode[] = [];
  const sections = new Map<string, LineSection>();
  for (const node of nodes) {
    if (node.kind === "group" || node.kind === "direct") {
      if (!q) groups.push(node);
      continue;
    }
    if (!match(node)) continue;
    const key = node.region || "其他地区";
    let section = sections.get(key);
    if (!section) {
      section = { key, cc: flagToCc(node.flag) ?? flagToCc(node.name), region: key, nodes: [] };
      sections.set(key, section);
    }
    section.nodes.push(node);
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
  const used = Math.max(0, info.upload) + Math.max(0, info.download);
  const expireDays = info.expire ? Math.ceil(((info.expire > 1e12 ? info.expire : info.expire * 1000) - now) / 86_400_000) : null;
  return {
    used,
    total: info.total,
    remaining: Math.max(0, info.total - used),
    pct: Math.min(100, (used / info.total) * 100),
    expireDays,
  };
}

export function expireLabel(days: number | null): string {
  if (days == null) return "未提供到期日";
  if (days <= 0) return "已到期";
  return days === 1 ? "24 小时内到期" : `${days} 天后到期`;
}

export const AUTO_PROBE_INTERVAL_MS = 60_000;
export const RESUME_PROBE_STALE_MS = 8_000;

export function shouldAutoProbe(opts: {
  connected: boolean;
  hidden: boolean;
  busy: boolean;
  lastProbedAt: number;
  now: number;
  minIntervalMs?: number;
}): boolean {
  if (!opts.connected || opts.hidden || opts.busy) return false;
  const minInterval = opts.minIntervalMs ?? AUTO_PROBE_INTERVAL_MS;
  return opts.lastProbedAt === 0 || opts.now < opts.lastProbedAt || opts.now - opts.lastProbedAt >= minInterval;
}

export function lineHeadline(live: SubscriptionLive): { cc: string | null; title: string; subtitle: string } {
  if (!live.mihomoConnected || !live.proxyName) {
    return { cc: null, title: cleanLabel(live.profileName) || "我的订阅", subtitle: `${live.nodeCount} 条线路 · 开启代理后生效` };
  }
  const how = live.selected && live.selected !== live.proxyName ? groupCopy(live.selected).title : "手动选择";
  return {
    cc: flagToCc(live.proxyFlag) ?? flagToCc(live.proxyName),
    title: cleanLabel(live.proxyName),
    subtitle: `${how} · ${cleanLabel(live.profileName)}`,
  };
}
