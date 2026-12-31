import type { LiveRule } from "../types/engine.ts";

interface RuleTypeMeta {
  id: string;
  label: string;
  placeholder: string;
  noResolve?: boolean;
}

export const RULE_TYPES: readonly [RuleTypeMeta, ...RuleTypeMeta[]] = [
  { id: "DOMAIN-SUFFIX", label: "域名后缀", placeholder: "openai.com" },
  { id: "DOMAIN", label: "完整域名", placeholder: "api.example.com" },
  { id: "DOMAIN-KEYWORD", label: "域名关键词", placeholder: "google" },
  { id: "GEOSITE", label: "站点集合", placeholder: "netflix" },
  { id: "IP-CIDR", label: "IP 段", placeholder: "10.8.0.0/16", noResolve: true },
  { id: "GEOIP", label: "国家 IP", placeholder: "JP", noResolve: true },
  { id: "PROCESS-NAME", label: "应用进程", placeholder: "Telegram" },
  { id: "DST-PORT", label: "目标端口", placeholder: "22" },
];

interface QuickRule {
  id: string;
  label: string;
  match: string;
  target: "proxy" | "DIRECT" | "REJECT";
}

export const QUICK_RULES: ReadonlyArray<QuickRule> = [
  { id: "netflix", label: "Netflix", match: "GEOSITE,netflix", target: "proxy" },
  { id: "youtube", label: "YouTube", match: "GEOSITE,youtube", target: "proxy" },
  { id: "telegram", label: "Telegram", match: "GEOSITE,telegram", target: "proxy" },
  { id: "apple", label: "Apple 服务", match: "GEOSITE,apple", target: "DIRECT" },
  { id: "steam", label: "Steam 下载", match: "DOMAIN-SUFFIX,steamcontent.com", target: "DIRECT" },
  { id: "ads", label: "广告", match: "GEOSITE,category-ads-all", target: "REJECT" },
];

const ruleHead = (line: string) =>
  line
    .trim()
    .split(",")
    .slice(0, 2)
    .map((p) => p.trim())
    .join(",")
    .toUpperCase();

function quickRuleLine(q: QuickRule, proxy: string): string {
  return `${q.match},${q.target === "proxy" ? proxy : q.target}`;
}

export function hasQuickRule(rules: string[], q: QuickRule): boolean {
  const head = q.match.toUpperCase();
  return rules.some((r) => ruleHead(r) === head);
}

export function toggleQuickRule(rules: string[], q: QuickRule, proxy: string): string[] {
  const head = q.match.toUpperCase();
  const kept = rules.filter((r) => r.trim() && ruleHead(r) !== head);
  return kept.length < rules.filter((r) => r.trim()).length ? kept : [quickRuleLine(q, proxy), ...kept];
}

export interface ParsedRule {
  type: string;
  payload: string;
  target: string;
  raw: string;
}

const TYPE_LABEL = new Map(RULE_TYPES.map((t) => [t.id, t.label]));

export function ruleTypeLabel(type: string): string {
  const upper = type.toUpperCase();
  if (upper === "MATCH") return "兜底";
  if (upper === "RULE-SET" || upper === "RULESET") return "规则集";
  if (upper === "AND" || upper === "OR" || upper === "NOT") return "组合";
  if (upper === "IP-CIDR6") return "IP 段";
  return TYPE_LABEL.get(upper) ?? type;
}

/** Keep the source index when comments are hidden or identical rules occur more than once. */
export function indexedCustomRules(lines: string[]) {
  return lines.flatMap((raw, index) => {
    const rule = parseRuleLine(raw);
    return rule ? [{ index, rule }] : [];
  });
}

export function parseRuleLine(raw: string): ParsedRule | null {
  const line = raw.trim();
  if (!line || line.startsWith("#")) return null;
  const parts = line.split(",").map((p) => p.trim());
  const type = (parts[0] ?? "").toUpperCase();
  if (type === "MATCH" || type === "FINAL") return { type: "MATCH", payload: "", target: parts[1] ?? "", raw: line };
  if (type === "AND" || type === "OR" || type === "NOT") {
    const close = line.lastIndexOf(")");
    const tail = line
      .slice(close + 1)
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    return { type, payload: line.slice(type.length + 1, close + 1), target: tail[0] ?? "", raw: line };
  }
  return { type, payload: parts[1] ?? "", target: parts[2] ?? "", raw: line };
}

/** Mihomo API 的驼峰规则类型（DomainSuffix / RuleSet / IPCIDR）归一成配置写法。 */
export function normalizeRuleType(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/^IPCIDR$/, "IP-CIDR")
    .replace(/^IPCIDR6$/, "IP-CIDR6")
    .replace(/^DOMAINSUFFIX$/, "DOMAIN-SUFFIX")
    .replace(/^DOMAINKEYWORD$/, "DOMAIN-KEYWORD")
    .replace(/^RULESET$/, "RULE-SET")
    .replace(/^PROCESSNAME$/, "PROCESS-NAME")
    .replace(/^DSTPORT$/, "DST-PORT");
}

export function fromLive(rule: LiveRule): ParsedRule {
  const type = normalizeRuleType(rule.ruleType);
  return { type, payload: rule.payload, target: rule.proxy, raw: `${type},${rule.payload},${rule.proxy}` };
}

/** 把内核实测连接的 rule / rulePayload / 命中策略组对回规则列表中的位置。 */
export function locateTracedRule(rules: ParsedRule[], rule: string, payload: string, target: string | undefined): number {
  if (!rule) return -1;
  const type = normalizeRuleType(rule);
  const p = payload.toLowerCase();
  const same = (r: ParsedRule) => r.type === type && r.payload.toLowerCase() === p;
  const exact = rules.findIndex((r) => same(r) && (!target || r.target === target));
  return exact >= 0 ? exact : rules.findIndex(same);
}

export function buildRule(type: string, payload: string, target: string): string | null {
  const meta = RULE_TYPES.find((t) => t.id === type);
  const value = payload
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, (m) => (type === "IP-CIDR" ? m : ""));
  if (!meta || !value || !target || value.includes(",")) return null;
  if (type === "DST-PORT" && !/^\d{1,5}(-\d{1,5})?$/.test(value)) return null;
  if (type === "IP-CIDR" && !/^[0-9a-f:.]+\/\d{1,3}$/i.test(value)) return null;
  if (type === "GEOIP" && !/^[a-z]{2}$|^(private|lan)$/i.test(value)) return null;
  const normalized = type === "GEOIP" ? value.toUpperCase() : type.startsWith("DOMAIN") ? value.toLowerCase() : value;
  return `${type},${normalized},${target}${meta.noResolve ? ",no-resolve" : ""}`;
}

export type TargetTone = "proxy" | "direct" | "reject";

export function targetTone(target: string): TargetTone {
  const upper = target.toUpperCase();
  if (upper === "DIRECT" || /直连|direct/i.test(target)) return "direct";
  if (upper === "REJECT" || upper === "REJECT-DROP" || /拦截|广告|reject/i.test(target)) return "reject";
  return "proxy";
}

export function targetLabel(target: string, clean: (s: string) => string): string {
  const upper = target.toUpperCase();
  if (upper === "DIRECT" || upper === "DIRECT-V4") return "直连";
  if (upper === "REJECT" || upper === "REJECT-DROP") return "拦截";
  return clean(target) || target;
}

export function filterRules(rules: ParsedRule[], query: string): ParsedRule[] {
  const q = query.trim().toLowerCase();
  if (!q) return rules;
  return rules.filter((r) => r.raw.toLowerCase().includes(q) || ruleTypeLabel(r.type).includes(q));
}

function yamlScalar(raw: string): string {
  const v = raw.trim();
  if (v.startsWith('"')) {
    try {
      return String(JSON.parse(v));
    } catch {
      return v.slice(1, -1);
    }
  }
  return v.startsWith("'") ? v.slice(1, -1).replace(/''/g, "'") : v;
}

export function parseYamlRules(yaml: string): ParsedRule[] {
  const out: ParsedRule[] = [];
  let inRules = false;
  for (const line of yaml.split(/\r?\n/)) {
    if (/^rules:\s*$/.test(line)) {
      inRules = true;
      continue;
    }
    if (inRules && /^[^\s-]/.test(line)) break;
    const m = inRules ? line.match(/^\s*-\s+(.+)$/) : null;
    const parsed = m?.[1] ? parseRuleLine(yamlScalar(m[1])) : null;
    if (parsed) out.push(parsed);
  }
  return out;
}

export function parseYamlGroupNames(yaml: string): string[] {
  const names: string[] = [];
  let inGroups = false;
  for (const line of yaml.split(/\r?\n/)) {
    if (/^proxy-groups:\s*$/.test(line)) {
      inGroups = true;
      continue;
    }
    if (inGroups && /^[^\s-]/.test(line)) break;
    const m = inGroups ? (line.match(/^\s*-\s+name:\s*(.+)$/) ?? line.match(/^\s*-\s+\{\s*name:\s*([^,}]+)/)) : null;
    if (m?.[1]) names.push(yamlScalar(m[1]));
  }
  return names.filter((n) => !HIDDEN_GROUPS.has(n));
}

// 合成时生成的内部组：GLOBAL、出口探针、择优中转（与后端 compose 常量一致），不作为规则走向展示。
const HIDDEN_GROUPS = new Set(["GLOBAL", "🔍 出口探针", "⛓ 中转择优"]);

export interface HostVerdict {
  host: string;
  hit: { rule: ParsedRule; index: number } | null;
  maybe: { rule: ParsedRule; index: number } | null;
}

const UNKNOWABLE = new Set(["GEOSITE", "RULE-SET", "RULESET"]);

export function normalizeHost(query: string): string | null {
  const host = query
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/[/:?#].*$/, "")
    .replace(/\.$/, "");
  return /^(?=.{3,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/.test(host) ? host : null;
}

export function matchHost(rules: ParsedRule[], query: string): HostVerdict | null {
  const host = normalizeHost(query);
  if (!host) return null;
  let maybe: HostVerdict["maybe"] = null;
  for (const [index, rule] of rules.entries()) {
    const p = rule.payload.toLowerCase();
    const hit =
      (rule.type === "DOMAIN" && host === p) ||
      (rule.type === "DOMAIN-SUFFIX" && (host === p || host.endsWith(`.${p}`))) ||
      (rule.type === "DOMAIN-KEYWORD" && p !== "" && host.includes(p)) ||
      rule.type === "MATCH";
    if (hit) return { host, hit: { rule, index }, maybe };
    if (!maybe && UNKNOWABLE.has(rule.type)) maybe = { rule, index };
  }
  return { host, hit: null, maybe };
}
