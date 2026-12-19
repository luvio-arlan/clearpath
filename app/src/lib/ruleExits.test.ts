import { test } from "node:test";
import assert from "node:assert/strict";
import { detectAiTarget, isAiHost, resolveRouteExits, reuseExitForHost, summarizeDestinations } from "./ruleExits.ts";
import { parseRuleLine, type ParsedRule } from "./rules.ts";
import type { ExitIpDetail, ExitProfileSnapshot } from "../types/engine.ts";

const rules = (lines: string[]) => lines.map(parseRuleLine).filter((r): r is ParsedRule => r !== null);

const detail = (ip: string): ExitIpDetail => ({
  ip,
  flag: "",
  countryCode: "US",
  regionLabel: "美国",
  city: null,
  asn: null,
  org: null,
  ipKind: "isp",
  ipKindLabel: "原生 ISP",
  purityScore: 95,
  purityLevel: "clean",
  isProxy: false,
  isVpn: false,
  isTor: false,
  isAbuser: false,
  dnsblChecked: 5,
  dnsblListed: 0,
  riskScore: 0,
});

const profile = (patch: Partial<ExitProfileSnapshot>): ExitProfileSnapshot => ({
  checkedAt: "",
  checkedAtMs: 0,
  mode: "rule",
  activeProxy: "Tokyo 03",
  overseas: detail("203.0.113.88"),
  aiExit: detail("198.51.100.24"),
  aiSameAsOverseas: false,
  aiServices: [],
  webChecks: [],
  direct: { ip: "116.228.0.1", location: "上海", isp: "电信", latencyMs: 18, isDirect: true },
  ipv6Leak: false,
  googleRegion: null,
  googleStatus: "ok",
  partial: false,
  error: null,
  ...patch,
});

const groups = [
  { name: "Proxy", leaf: "Tokyo 03" },
  { name: "AI", leaf: "San Jose 02" },
  { name: "Media", leaf: "HK 01" },
  { name: "Fallback", leaf: "DIRECT" },
];

test("AI target follows the first rule that catches an AI domain", () => {
  const list = rules(["DOMAIN-SUFFIX,cn,DIRECT", "DOMAIN-SUFFIX,openai.com,AI", "DOMAIN-SUFFIX,chatgpt.com,Proxy", "MATCH,Proxy"]);
  assert.equal(detectAiTarget(list), "Proxy");
  assert.equal(detectAiTarget(rules(["GEOSITE,openai,AI", "MATCH,Proxy"])), "AI");
  assert.equal(detectAiTarget(rules(["GEOSITE,netflix,Media", "MATCH,Proxy"])), "Proxy");
  assert.equal(detectAiTarget([]), null);
});

test("groups resolve to measured exits only for probed leaves", () => {
  const exits = resolveRouteExits(["Proxy", "AI", "Media", "DIRECT", "REJECT", "Fallback"], groups, profile({}), "AI");
  assert.equal(exits.get("Proxy")?.kind, "measured");
  assert.equal(exits.get("Proxy")?.detail?.ip, "203.0.113.88");
  assert.equal(exits.get("AI")?.detail?.ip, "198.51.100.24");
  assert.equal(exits.get("Media")?.kind, "unmeasured");
  assert.equal(exits.get("Media")?.leaf, "HK 01");
  assert.equal(exits.get("DIRECT")?.kind, "direct");
  assert.equal(exits.get("DIRECT")?.direct?.ip, "116.228.0.1");
  assert.equal(exits.get("REJECT")?.kind, "reject");
  assert.equal(exits.get("Fallback")?.kind, "direct");
});

test("AI sharing the main exit maps its leaf to the main IP", () => {
  const exits = resolveRouteExits(["AI"], groups, profile({ aiExit: null }), "AI");
  assert.equal(exits.get("AI")?.detail?.ip, "203.0.113.88");
});

test("without a live catalog proxy targets stay unknown", () => {
  const exits = resolveRouteExits(["Proxy", "DIRECT"], [], profile({}), "Proxy");
  assert.equal(exits.get("Proxy")?.kind, "unknown");
  assert.equal(exits.get("DIRECT")?.kind, "direct");
});

test("destinations rank measured proxies first, then by rule count", () => {
  const list = rules(["DOMAIN,a.com,Media", "DOMAIN,b.com,Media", "DOMAIN,c.com,DIRECT", "DOMAIN,d.com,AI", "MATCH,Proxy"]);
  const exits = resolveRouteExits(["Media", "DIRECT", "AI", "Proxy"], groups, profile({}), "AI");
  assert.deepEqual(
    summarizeDestinations(list, exits).map((d) => [d.exit.target, d.count]),
    [
      ["AI", 1],
      ["Proxy", 1],
      ["Media", 2],
      ["DIRECT", 1],
    ],
  );
});

test("route trace reuses split AI exit IP for AI hosts instead of general relay IP", () => {
  const p = profile({ activeProxy: "San Jose" });
  assert.equal(isAiHost("Claude.ai"), true);
  assert.equal(isAiHost("api.openai.com"), true);
  assert.equal(isAiHost("muse.ai"), true);
  assert.equal(isAiHost("www.meta.ai"), true);
  assert.equal(isAiHost("auth.meta.com"), true);
  assert.equal(isAiHost("github.com"), false);
  assert.equal(reuseExitForHost("claude.ai", "San Jose", p)?.ip, "198.51.100.24");
  assert.equal(reuseExitForHost("muse.ai", "San Jose", p)?.ip, "198.51.100.24");
  assert.equal(reuseExitForHost("github.com", "San Jose", p)?.ip, "203.0.113.88");
  assert.equal(reuseExitForHost("claude.ai", "San Jose", profile({ activeProxy: "San Jose", aiExit: null }))?.ip, "203.0.113.88");
  assert.equal(reuseExitForHost("claude.ai", "Other", p), null);
});
