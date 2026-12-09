import test from "node:test";
import assert from "node:assert/strict";
import {
  aiLatencyTone,
  buildRiskBadges,
  ccFlag,
  describeAiStatus,
  describeExitSource,
  summarizeAi,
  describeIpKind,
  describePurity,
  describeShieldTile,
} from "./exitProfile.ts";
import type { ExitIpDetail } from "../types/engine.ts";

const sampleIp = (over: Partial<ExitIpDetail> = {}): ExitIpDetail => ({
  ip: "203.0.113.88",
  flag: "🇺🇸",
  countryCode: "US",
  regionLabel: "美国 · Los Angeles",
  city: "Los Angeles",
  asn: "AS174",
  org: "Cogent",
  ipKind: "dual_isp",
  ipKindLabel: "原生双 ISP",
  purityScore: 96,
  purityLevel: "clean",
  isProxy: false,
  isVpn: false,
  isTor: false,
  isAbuser: false,
  dnsblChecked: 5,
  dnsblListed: 0,
  riskScore: 0.02,
  ...over,
});

test("purity, IP kind, and risk badges reflect clean ISP vs flagged datacenter", () => {
  assert.deepEqual(describePurity(96, "clean"), { label: "极净", tone: "emerald" });
  assert.deepEqual(describePurity(84, "clean"), { label: "纯净", tone: "emerald" });
  assert.deepEqual(describePurity(68, "watch"), { label: "注意", tone: "amber" });
  assert.deepEqual(describePurity(40, "high"), { label: "高危", tone: "rose" });
  assert.deepEqual(describePurity(null, "unknown"), { label: "待核验", tone: "zinc" });
  assert.deepEqual(describePurity(null, "pending"), { label: "核验中", tone: "sky" });

  assert.equal(describeIpKind(sampleIp()).tone, "emerald");
  assert.equal(describeIpKind(sampleIp({ ipKind: "datacenter", ipKindLabel: "机房 IP" })).tone, "amber");
  assert.equal(describeAiStatus("challenge").tone, "amber");

  const cleanBadges = buildRiskBadges(sampleIp(), false);
  assert.deepEqual(
    cleanBadges.map((b) => b.label),
    ["DNSBL 0/5", "无风控标记", "IPv6 零泄露"]
  );

  const riskyBadges = buildRiskBadges(
    sampleIp({ dnsblListed: 1, isProxy: true, isTor: true }),
    true
  );
  assert.equal(riskyBadges[0].tone, "rose");
  assert.equal(riskyBadges[1].tone, "rose");
  assert.equal(riskyBadges[2].label, "IPv6 泄露");
});

test("shield tile shows active TUN protection instead of misleading standby copy", () => {
  const active = describeShieldTile({
    connected: true,
    isDirect: false,
    tunEnabled: true,
    tunStack: "mixed",
    systemProxy: false,
    mixedPort: 7897,
    ipv6Leak: null,
    fakeIpEnabled: true,
  });
  assert.equal(active.title, "TUN 守护");
  assert.equal(active.tone, "emerald");

  const verified = describeShieldTile({
    connected: true,
    isDirect: false,
    tunEnabled: true,
    tunStack: "mixed",
    systemProxy: false,
    mixedPort: 7897,
    ipv6Leak: false,
    fakeIpEnabled: true,
  });
  assert.equal(verified.title, "零泄露");

  const leaked = describeShieldTile({
    connected: true,
    isDirect: false,
    tunEnabled: true,
    tunStack: "mixed",
    systemProxy: false,
    mixedPort: 7897,
    ipv6Leak: true,
    fakeIpEnabled: true,
  });
  assert.equal(leaked.tone, "rose");
});

test("per-service AI exits carry flag, provenance and a plain summary", () => {
  assert.equal(ccFlag("us"), "🇺🇸");
  assert.equal(ccFlag("JP"), "🇯🇵");
  assert.equal(ccFlag(null), "");
  assert.equal(ccFlag("USA"), "");
  assert.match(describeExitSource("google", "192.220.61.0/24"), /\/24/);
  assert.match(describeExitSource("google", "192.220.61.94"), /吻合/);
  assert.match(describeExitSource("cloudflare", "1.2.3.4"), /Cloudflare/);
  assert.match(describeExitSource(null, null), /未回显/);

  const svc = (status: string) => ({ key: status, name: status, status, region: "US", exitIp: null, exitSource: null, latencyMs: 100, detail: "" });
  assert.deepEqual(summarizeAi([svc("clean"), svc("clean")]), { label: "全部可用", tone: "emerald" });
  assert.equal(summarizeAi([svc("clean"), svc("unavailable")]).tone, "amber");
  assert.equal(summarizeAi([svc("clean"), svc("blocked")]).tone, "rose");
  assert.equal(summarizeAi([]).tone, "zinc");
});

test("AI latency tone grades warm round-trips", () => {
  assert.equal(aiLatencyTone(180), "emerald");
  assert.equal(aiLatencyTone(520), "amber");
  assert.equal(aiLatencyTone(1200), "rose");
  assert.equal(aiLatencyTone(null), "zinc");
});
