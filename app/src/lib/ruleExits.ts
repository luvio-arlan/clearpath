import type { DirectExitInfo, ExitIpDetail, ExitProfileSnapshot } from "../types/engine.ts";
import { normalizeHost, targetTone, type ParsedRule, type TargetTone } from "./rules.ts";

type RouteExitKind = "measured" | "direct" | "reject" | "unmeasured" | "unknown";

export interface RouteExit {
  target: string;
  tone: TargetTone;
  leaf: string | null;
  kind: RouteExitKind;
  detail: ExitIpDetail | null;
  direct: DirectExitInfo | null;
}

export interface GroupLeaf {
  name: string;
  leaf: string | null;
}

export interface Destination {
  exit: RouteExit;
  count: number;
}

const AI_HOSTS = ["chatgpt.com", "claude.ai", "api.anthropic.com"];
const AI_SUFFIXES = [
  "anthropic.com",
  "claude.ai",
  "claude.com",
  "claudeusercontent.com",
  "anthropic.auth0.com",
  "clau.de",
  "openai.com",
  "chatgpt.com",
  "chat.com",
  "oaistatic.com",
  "oaiusercontent.com",
  "sora.com",
  "ai.com",
  "gemini.google.com",
  "generativelanguage.googleapis.com",
  "aistudio.google.com",
  "ai.google.dev",
  "makersuite.google.com",
  "notebooklm.google.com",
  "notebooklm.google",
  "jules.google.com",
  "idx.google.com",
  "opal.google.com",
  "deepmind.com",
  "deepmind.google",
  "alkalimakersuite-pa.clients6.google.com",
  "labs.google",
  "muse.ai",
  "meta.ai",
  "metaaiusercontent.com",
  "auth.meta.com",
  "accountscenter.meta.com",
  "perplexity.ai",
  "pplx.ai",
  "x.ai",
  "grok.com",
  "cursor.sh",
  "cursor.com",
  "cursor-cdn.com",
  "cursorapi.com",
  "codeium.com",
  "windsurf.com",
  "githubcopilot.com",
  "copilot-proxy.githubusercontent.com",
  "openrouter.ai",
  "huggingface.co",
  "hf.co",
  "groq.com",
  "mistral.ai",
  "poe.com",
  "cohere.com",
  "replicate.com",
  "together.xyz",
  "fireworks.ai",
  "withpersona.com",
  "arkoselabs.com",
];
const AI_SET = /openai|chatgpt|anthropic|claude|gemini|category-ai|(^|[-_])ai($|[-_])/i;

export function isAiHost(raw: string): boolean {
  const host = (normalizeHost(raw) ?? raw).toLowerCase();
  return AI_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
}

/** 复用当前出口画像时区分普通出海与 AI 二次分流：服务端若把 AI 转发到落地机，查询 claude.ai 等应显示 aiExit。 */
export function reuseExitForHost(host: string, leaf: string | undefined, profile: ExitProfileSnapshot | null): ExitIpDetail | null {
  if (!leaf || !profile || profile.activeProxy !== leaf) return null;
  if (isAiHost(host)) return profile.aiExit ?? profile.overseas ?? null;
  return profile.overseas ?? null;
}

/** 出口画像里 AI 探测走的是哪条规则：按顺序找第一条能命中 AI 域名（或明显是 AI 集合）的规则。 */
export function detectAiTarget(rules: ParsedRule[]): string | null {
  for (const rule of rules) {
    const p = rule.payload.toLowerCase();
    const type = rule.type.toUpperCase();
    if (type === "MATCH") return rule.target;
    if ((type === "GEOSITE" || type === "RULE-SET") && AI_SET.test(p)) return rule.target;
    const hit = AI_HOSTS.some((h) => {
      const host = normalizeHost(h) ?? h;
      return (
        (type === "DOMAIN" && host === p) ||
        (type === "DOMAIN-SUFFIX" && (host === p || host.endsWith(`.${p}`))) ||
        (type === "DOMAIN-KEYWORD" && p !== "" && host.includes(p))
      );
    });
    if (hit) return rule.target;
  }
  return null;
}

/** 把规则走向（策略组 / 节点 / DIRECT / REJECT）解析到实测出口；只有真实探测过的节点才标 measured。 */
export function resolveRouteExits(
  targets: string[],
  groups: GroupLeaf[],
  profile: ExitProfileSnapshot | null,
  aiTarget: string | null,
): Map<string, RouteExit> {
  const byName = new Map(groups.map((g) => [g.name, g.leaf]));
  const leafOf = (target: string): string | null => {
    if (byName.has(target)) return byName.get(target) ?? null;
    return groups.length > 0 ? target : null;
  };
  const measured = new Map<string, ExitIpDetail>();
  if (profile?.activeProxy && profile.overseas) measured.set(profile.activeProxy, profile.overseas);
  const aiLeaf = aiTarget ? leafOf(aiTarget) : null;
  const aiDetail = profile?.aiExit ?? profile?.overseas ?? null;
  if (aiLeaf && aiDetail && targetTone(aiLeaf) === "proxy") measured.set(aiLeaf, aiDetail);

  const out = new Map<string, RouteExit>();
  for (const target of targets) {
    if (out.has(target)) continue;
    const leaf = leafOf(target);
    const tone = targetTone(leaf ?? target);
    const base = { target, tone, leaf, detail: null, direct: null };
    if (tone === "direct") out.set(target, { ...base, kind: "direct", direct: profile?.direct ?? null });
    else if (tone === "reject") out.set(target, { ...base, kind: "reject" });
    else if (!leaf) out.set(target, { ...base, kind: "unknown" });
    else {
      const detail = measured.get(leaf) ?? null;
      out.set(target, { ...base, kind: detail ? "measured" : "unmeasured", detail });
    }
  }
  return out;
}

export function summarizeDestinations(rules: ParsedRule[], exits: Map<string, RouteExit>): Destination[] {
  const counts = new Map<string, number>();
  for (const r of rules) if (r.target) counts.set(r.target, (counts.get(r.target) ?? 0) + 1);
  const rank: Record<RouteExitKind, number> = { measured: 0, unmeasured: 1, unknown: 1, direct: 2, reject: 3 };
  return [...counts.entries()]
    .flatMap(([target, count]) => {
      const exit = exits.get(target);
      return exit ? [{ exit, count }] : [];
    })
    .sort((a, b) => rank[a.exit.kind] - rank[b.exit.kind] || b.count - a.count);
}
