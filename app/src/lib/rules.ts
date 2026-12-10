import type { LiveRule } from "../types/engine.ts";

export interface RuleTypeMeta {
  id: string;
  label: string;
  placeholder: string;
  noResolve?: boolean;
}

export const RULE_TYPES: ReadonlyArray<RuleTypeMeta> = [
  { id: "DOMAIN-SUFFIX", label: "域名后缀", placeholder: "openai.com" },
  { id: "DOMAIN", label: "完整域名", placeholder: "api.example.com" },
  { id: "DOMAIN-KEYWORD", label: "域名关键词", placeholder: "google" },
  { id: "GEOSITE", label: "站点集合", placeholder: "netflix" },
  { id: "IP-CIDR", label: "IP 段", placeholder: "10.8.0.0/16", noResolve: true },
  { id: "GEOIP", label: "国家 IP", placeholder: "JP", noResolve: true },
  { id: "PROCESS-NAME", label: "应用进程", placeholder: "Telegram" },
  { id: "DST-PORT", label: "目标端口", placeholder: "22" },
];

export const QUICK_RULES: ReadonlyArray<{ label: string; rule: (proxy: string) => string }> = [
  { label: "Netflix 走代理", rule: (p) => `GEOSITE,netflix,${p}` },
  { label: "Telegram 走代理", rule: (p) => `GEOSITE,telegram,${p}` },
  { label: "Apple 服务直连", rule: () => "GEOSITE,apple,DIRECT" },
  { label: "Steam 下载直连", rule: () => "DOMAIN-SUFFIX,steamcontent.com,DIRECT" },
  { label: "拦截广告", rule: () => "GEOSITE,category-ads-all,REJECT" },
];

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

export function parseRuleLine(raw: string): ParsedRule | null {
  const line = raw.trim();
  if (!line || line.startsWith("#")) return null;
  const parts = line.split(",").map((p) => p.trim());
  const type = (parts[0] ?? "").toUpperCase();
  if (type === "MATCH" || type === "FINAL") return { type: "MATCH", payload: "", target: parts[1] ?? "", raw: line };
  if (type === "AND" || type === "OR" || type === "NOT") {
    const close = line.lastIndexOf(")");
    const tail = line.slice(close + 1).split(",").map((p) => p.trim()).filter(Boolean);
    return { type, payload: line.slice(type.length + 1, close + 1), target: tail[0] ?? "", raw: line };
  }
  return { type, payload: parts[1] ?? "", target: parts[2] ?? "", raw: line };
}

export function fromLive(rule: LiveRule): ParsedRule {
  const type = rule.ruleType.toUpperCase().replace(/^IPCIDR$/, "IP-CIDR").replace(/^DOMAINSUFFIX$/, "DOMAIN-SUFFIX").replace(/^DOMAINKEYWORD$/, "DOMAIN-KEYWORD").replace(/^RULESET$/, "RULE-SET");
  return { type, payload: rule.payload, target: rule.proxy, raw: `${type},${rule.payload},${rule.proxy}` };
}

export function buildRule(type: string, payload: string, target: string): string | null {
  const meta = RULE_TYPES.find((t) => t.id === type);
  const value = payload.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, (m) => (type === "IP-CIDR" ? m : ""));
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
  if (upper === "DIRECT") return "直连";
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
    if (inRules && /^\S/.test(line)) break;
    const m = inRules ? line.match(/^\s+-\s+(.+)$/) : null;
    const parsed = m ? parseRuleLine(yamlScalar(m[1])) : null;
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
    if (inGroups && /^\S/.test(line)) break;
    const m = inGroups ? line.match(/^\s+-\s+name:\s*(.+)$/) ?? line.match(/^\s+-\s+\{\s*name:\s*([^,}]+)/) : null;
    if (m) names.push(yamlScalar(m[1]));
  }
  return names.filter((n) => n !== "GLOBAL");
}
