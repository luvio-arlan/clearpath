import { CONFIG_LIMITS } from "./configLimits.ts";
import type { BypassEntry, BypassKind, ParsedProxyPreview, ProxyChain } from "../types/subscription.ts";

interface BypassParseResult {
  raw: string;
  entry?: BypassEntry;
  error?: string;
  suggestion?: BypassEntry;
}

const RULE_PREFIX: Record<string, BypassKind> = {
  DOMAIN: "domain",
  "DOMAIN-SUFFIX": "suffix",
  "DOMAIN-KEYWORD": "keyword",
  "IP-CIDR": "cidr",
  "IP-CIDR6": "cidr",
};

const RULE_LINE = /^\s*(DOMAIN|DOMAIN-SUFFIX|DOMAIN-KEYWORD|IP-CIDR6?)\s*,/i;
const LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;

function canonicalDomain(raw: string): string | null {
  const s = raw.trim().replace(/\.$/, "").toLowerCase();
  return s.length > 0 && s.length <= 253 && s.split(".").every((l) => LABEL.test(l)) ? s : null;
}

function parseIpv4(s: string): number | null {
  const parts = s.split(".");
  if (parts.length !== 4 || !parts.every((p) => /^(?:0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255)) return null;
  return parts.reduce((acc, p) => acc * 256 + Number(p), 0);
}

function expandIpv6(address: string): bigint | null {
  let s = address;
  if (address.includes(".")) {
    const offset = address.lastIndexOf(":") + 1;
    const v4 = parseIpv4(address.slice(offset));
    if (!offset || v4 === null) return null;
    s = `${address.slice(0, offset)}${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  if (!/^[0-9a-f:]+$/i.test(s) || s.split("::").length > 2) return null;
  const [head, tail] = s.includes("::") ? s.split("::") : [s, null];
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const fill = tail === null ? 0 : 8 - h.length - t.length;
  if (tail !== null && fill < 1) return null;
  const groups = [...h, ...Array<string>(Math.max(fill, 0)).fill("0"), ...t];
  if (groups.length !== 8 || fill < 0 || (tail === null && h.length !== 8)) return null;
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  return groups.reduce((acc, g) => (acc << 16n) + BigInt(parseInt(g, 16)), 0n);
}

function formatIpv6(v: bigint): string {
  const groups = Array.from({ length: 8 }, (_, i) => Number((v >> BigInt(112 - i * 16)) & 0xffffn));
  let best = { start: -1, len: 0 };
  for (let i = 0; i < 8; ) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > best.len && j - i > 1) best = { start: i, len: j - i };
    i = j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (best.start < 0) return hex.join(":");
  return `${hex.slice(0, best.start).join(":")}::${hex.slice(best.start + best.len).join(":")}`;
}

export function canonicalCidr(raw: string): string | null {
  const [ip = "", lenRaw, extra] = raw.trim().split("/");
  if (extra !== undefined) return null;
  const len = lenRaw === undefined ? null : /^\d{1,3}$/.test(lenRaw) ? Number(lenRaw) : NaN;
  const v4 = parseIpv4(ip);
  if (v4 !== null) {
    const bits = len ?? 32;
    if (!(bits >= 0 && bits <= 32)) return null;
    const masked = bits === 0 ? 0 : (v4 & (0xffffffff << (32 - bits))) >>> 0;
    return `${[24, 16, 8, 0].map((s) => (masked >>> s) & 255).join(".")}/${bits}`;
  }
  if (ip.startsWith("[") !== ip.endsWith("]")) return null;
  const v6 = expandIpv6(ip.replace(/^\[|\]$/g, ""));
  if (v6 === null) return null;
  const bits = len ?? 128;
  if (!(bits >= 0 && bits <= 128)) return null;
  const mask = bits === 0 ? 0n : ((1n << 128n) - 1n) ^ ((1n << BigInt(128 - bits)) - 1n);
  return `${formatIpv6(v6 & mask)}/${bits}`;
}

// Equivalent to compose::valid_dns_entry for the custom domain resolver editor.
function validEntryDns(value: string): boolean {
  if (/[\s\p{Cc}]/u.test(value)) return false;
  if (/^(https|tls|quic|udp|tcp|dhcp|rcode):\/\/.+$/i.test(value) || value.toLowerCase() === "system") return true;
  if (parseIpv4(value) !== null || expandIpv6(value) !== null) return true;
  const match = /^(?:\[([^\]]+)\]|([\d.]+)):(\d+)$/.exec(value);
  if (!match || Number(match[3]) > 65535) return false;
  return match[1] ? expandIpv6(match[1]) !== null : parseIpv4(match[2] ?? "") !== null;
}

export function parseEntryDns(raw: string): { dns: string[]; error: string | null } {
  const dns = raw.split(/[,，\s]+/).filter(Boolean);
  if (dns.length > CONFIG_LIMITS.entryDns) return { dns, error: `最多 ${CONFIG_LIMITS.entryDns} 个 DNS` };
  if (!dns.every(validEntryDns)) return { dns, error: "DNS 地址格式无效" };
  return { dns, error: null };
}

function make(kind: BypassKind, value: string): BypassEntry {
  return { kind, value, dns: [], enabled: true, note: "" };
}

function hostOf(raw: string): string {
  let s = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  s = s.split(/[/?#]/)[0] ?? "";
  s = s.slice(s.lastIndexOf("@") + 1);
  if (s.startsWith("[")) return s.slice(1, s.indexOf("]") > 0 ? s.indexOf("]") : undefined);
  return (s.match(/:/g) ?? []).length === 1 ? (s.split(":")[0] ?? s) : s;
}

export function parseBypassLine(line: string): BypassParseResult | null {
  const raw = line.trim();
  if (!raw || raw.startsWith("#")) return null;
  const rule = raw.split(",").map((p) => p.trim());
  const [head = "", body = ""] = rule;
  const ruleKind = rule.length >= 2 ? RULE_PREFIX[head.toUpperCase()] : undefined;
  if (ruleKind) {
    const value = ruleKind === "cidr" ? canonicalCidr(body) : ruleKind === "keyword" ? keyword(body) : canonicalDomain(body);
    return value ? { raw, entry: make(ruleKind, value) } : { raw, error: "规则内容无效" };
  }
  if (/^[\d.]+(\/\d+)?$/.test(raw) || (raw.includes(":") && /^[0-9a-f:[\]]+(\/\d+)?$/i.test(raw))) {
    const cidr = canonicalCidr(raw);
    return cidr ? { raw, entry: make("cidr", cidr) } : { raw, error: "IP 或网段格式无效" };
  }
  if (/^(\*\.|\+\.|\.)/.test(raw)) {
    const value = canonicalDomain(raw.replace(/^(\*\.|\+\.|\.)/, ""));
    return value ? { raw, entry: make("suffix", value) } : { raw, error: "域名格式无效" };
  }
  const host = hostOf(raw);
  const asIp = canonicalCidr(host);
  if (asIp) return { raw, entry: make("cidr", asIp) };
  if (/[^\p{ASCII}]/u.test(host)) return { raw, error: "请使用 Punycode（xn--）形式的域名" };
  const domain = canonicalDomain(host);
  if (!domain) return { raw, error: "无法识别为网址、域名或 IP 段" };
  const labels = domain.split(".");
  const suggestion = labels.length >= 3 ? make("suffix", labels.slice(-2).join(".")) : undefined;
  return { raw, entry: make("domain", domain), suggestion };
}

function keyword(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  return s && s.length <= 64 && /^[a-z0-9._-]+$/.test(s) ? s : null;
}

export function parseBypassInput(text: string): BypassParseResult[] {
  return text
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("#"))
    .flatMap((line) => (RULE_LINE.test(line) ? [line] : line.split(/[，,;；\s]+/)))
    .map(parseBypassLine)
    .filter((r): r is BypassParseResult => r !== null);
}

export const bypassKey = (e: Pick<BypassEntry, "kind" | "value">) => `${e.kind}:${e.value}`;

export function mergeBypass(existing: BypassEntry[], added: BypassEntry[]): BypassEntry[] {
  const seen = new Set(existing.map(bypassKey));
  return [...existing, ...added.filter((e) => !seen.has(bypassKey(e)) && seen.add(bypassKey(e)))];
}

interface FakeIpParseResult {
  raw: string;
  filter?: string;
  cidrBypass?: BypassEntry;
  error?: string;
}

function parseFakeIpLine(line: string): FakeIpParseResult | null {
  const raw = line.trim();
  if (!raw || raw.startsWith("#")) return null;
  const parts = raw.split(",").map((p) => p.trim());
  const [head = "", payload = ""] = parts;
  if (parts.length >= 2) {
    const kind = head.toUpperCase();
    if (kind === "DOMAIN") {
      const d = canonicalDomain(payload);
      return d ? { raw, filter: d } : { raw, error: "域名格式无效" };
    }
    if (kind === "DOMAIN-SUFFIX") {
      const d = canonicalDomain(payload.replace(/^\.+/, ""));
      return d ? { raw, filter: `+.${d}` } : { raw, error: "域名格式无效" };
    }
    if (kind === "IP-CIDR" || kind === "IP-CIDR6") {
      const cidr = canonicalCidr(payload);
      return cidr ? { raw, cidrBypass: make("cidr", cidr) } : { raw, error: "IP 或网段格式无效" };
    }
  }
  const lower = raw.toLowerCase();
  if (lower.startsWith("geosite:") || lower.startsWith("rule-set:")) {
    const tag = lower.slice(lower.indexOf(":") + 1);
    return tag && /^[a-z0-9_@.-]{1,64}$/.test(tag) ? { raw, filter: lower } : { raw, error: "规则集标签无效" };
  }
  if (/^[\d.]+(\/\d+)?$/.test(raw) || (raw.includes(":") && /^[0-9a-f:[\]]+(\/\d+)?$/i.test(raw))) {
    const cidr = canonicalCidr(raw);
    return cidr ? { raw, cidrBypass: make("cidr", cidr) } : { raw, error: "IP 或网段格式无效" };
  }
  const host = raw.includes("://") ? hostOf(raw) : lower;
  const asIp = canonicalCidr(host);
  if (asIp) return { raw, cidrBypass: make("cidr", asIp) };
  if (/[^\p{ASCII}]/u.test(host)) return { raw, error: "请使用 Punycode（xn--）域名" };
  const trimmed = host.replace(/\.$/, "");
  const prefix = trimmed.startsWith("+.") ? "+." : trimmed.startsWith("*.") ? "*." : trimmed.startsWith(".") ? "+." : "";
  const body = prefix ? trimmed.slice(trimmed.startsWith(".") ? 1 : 2) : trimmed;
  const valid = body.length > 0 && body.length <= 253 && body.split(".").every((label) => label === "*" || LABEL.test(label));
  return valid ? { raw, filter: `${prefix}${body}` } : { raw, error: "无法识别为域名、通配符或 IP 段" };
}

export function parseFakeIpInput(text: string): FakeIpParseResult[] {
  return text
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("#"))
    .flatMap((line) => (RULE_LINE.test(line) ? [line] : line.split(/[，,;；\s]+/)))
    .map(parseFakeIpLine)
    .filter((r): r is FakeIpParseResult => r !== null);
}

export function mergeFakeIpFilter(existing: string[], added: string[]): string[] {
  const seen = new Set(existing.map((s) => s.toLowerCase()));
  return [...existing, ...added.filter((s) => !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()))];
}

export function describeBypass(e: BypassEntry): string {
  switch (e.kind) {
    case "domain":
      return "仅此域名";
    case "suffix":
      return "域名及所有子域名";
    case "keyword":
      return "域名包含关键词（范围较大）";
    default:
      return "网段不经过 TUN";
  }
}

const RELAY_HINT = /中转|线路|入口|前置|relay|transit|ingress|bridge/i;
const LANDING_HINT = /落地|出口|家宽|原生|landing|egress|exit|residential/i;

type ChainNode = Pick<ParsedProxyPreview, "name"> & { server?: string };

const normHost = (s = "") =>
  s
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();

export function entryHosts(nodes: readonly ChainNode[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const node of nodes) if (!index.has(node.name)) index.set(node.name, normHost(node.server));
  return index;
}

export function sharedEntryHost(relay: string, landing: string, hosts: ReadonlyMap<string, string>): string | null {
  const a = hosts.get(relay);
  return a && a === hosts.get(landing) ? a : null;
}

/** 与后端 compose::RELAY_POOL 一致：链路中转取此值时由订阅节点组成测速择优组，单节点断线自动切换。 */
export const RELAY_POOL = "⛓ 中转择优";

/** 另购的静态 IP（1–3 个节点的小订阅）默认挂到主订阅的择优中转后面。 */
export function suggestCrossChains(profiles: { nodes: ChainNode[] }[]): ProxyChain[] {
  if (!profiles.some((p) => p.nodes.length >= 5)) return [];
  return profiles
    .filter((p) => p.nodes.length > 0 && p.nodes.length <= 3 && suggestChains(p.nodes).length === 0)
    .flatMap((p) => p.nodes.map((n) => ({ relay: RELAY_POOL, landing: n.name, enabled: true })));
}

export function suggestChains(nodes: ChainNode[]): ProxyChain[] {
  const suggestions = rawSuggestions(nodes);
  if (!suggestions.length) return [];
  const hosts = entryHosts(nodes);
  return suggestions.filter((c) => !sharedEntryHost(c.relay, c.landing, hosts));
}

function rawSuggestions(nodes: ChainNode[]): ProxyChain[] {
  const relays = nodes.filter((n) => RELAY_HINT.test(n.name) && !LANDING_HINT.test(n.name));
  const landings = nodes.filter((n) => LANDING_HINT.test(n.name) && !RELAY_HINT.test(n.name));
  const [a, b] = nodes;
  if (a && b && nodes.length === 2 && relays.length + landings.length === 1) {
    const relay = relays[0] ?? (a === landings[0] ? b : a);
    const landing = relay === a ? b : a;
    return [{ relay: relay.name, landing: landing.name, enabled: true }];
  }
  const [relay] = relays;
  if (!relay || relays.length !== 1) return [];
  return landings.map((l) => ({ relay: relay.name, landing: l.name, enabled: true }));
}
