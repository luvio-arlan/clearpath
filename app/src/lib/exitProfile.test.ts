import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRiskBadges,
  isUsableProfile,
  describeAiStatus,
  describeExitSource,
  describeSampling,
  summarizeAi,
  summarizeWeb,
  describeIpKind,
  describePurity,
  describeShieldTile,
} from "./exitProfile.ts";
import { buildPreviewExitProfile } from "./preview.ts";
import type { ExitIpDetail } from "../types/engine.ts";

test("missing checks stay unknown and partial failures stay visible", () => {
  assert.deepEqual(summarizeWeb([]), { label: "未检测", tone: "zinc" });
  assert.deepEqual(summarizeWeb([{ ok: true }, { ok: false }]), { label: "1 / 2 可达", tone: "amber" });
  assert.equal(summarizeWeb([{ ok: false }]).tone, "rose");
  assert.equal(summarizeWeb([{ ok: true }]).tone, "emerald");
});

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
    ["DNSBL 0/5", "未发现风险标记", "未发现 IPv6 泄露"],
  );

  assert.deepEqual(
    buildRiskBadges(sampleIp({ isVpn: null }), null).map((b) => b.label),
    ["DNSBL 0/5"],
  );
  const riskyBadges = buildRiskBadges(sampleIp({ dnsblListed: 1, isProxy: true, isTor: true }), true);
  assert.equal(riskyBadges[0]?.tone, "rose");
  assert.equal(riskyBadges[1]?.tone, "rose");
  assert.equal(riskyBadges[2]?.label, "IPv6 泄露");

  const proxyV6Badges = buildRiskBadges(sampleIp(), false, "proxy_ipv6", "经代理节点 IPv6 出站（US）");
  assert.ok(buildRiskBadges(sampleIp(), null, "region_mismatch").some((b) => b.label === "IPv6 地区待核实" && b.tone === "amber"));
  assert.equal(proxyV6Badges[2]?.label, "代理 IPv6 出站");
  assert.equal(proxyV6Badges[2]?.tone, "amber");
  assert.match(proxyV6Badges[2]?.title ?? "", /US/);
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
  assert.equal(active.title, "TUN 已开启");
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
  assert.equal(verified.title, "未发现 IPv6 泄露");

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

  const proxyV6 = describeShieldTile({
    connected: true,
    isDirect: false,
    tunEnabled: true,
    tunStack: "mixed",
    systemProxy: false,
    mixedPort: 7897,
    ipv6Leak: false,
    ipv6Status: "proxy_ipv6",
    ipv6Summary: "经代理节点 IPv6 出站（US · 未泄露本机）",
    fakeIpEnabled: true,
  });
  assert.equal(proxyV6.title, "代理 IPv6 出站");
  assert.equal(proxyV6.tone, "amber");
  assert.match(proxyV6.detail, /未泄露本机/);
});

test("per-service AI exits carry provenance and a plain summary", () => {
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

test("exit snapshots expire after ten minutes and reject partial data or clock rollback", () => {
  const p = { ...buildPreviewExitProfile(), checkedAtMs: 500, partial: false, error: null };
  assert.equal(isUsableProfile(p, 499), false);
  assert.equal(isUsableProfile(p, 600_499), true);
  assert.equal(isUsableProfile(p, 600_500), false);
  assert.equal(isUsableProfile({ ...p, partial: true }, 501), false);
});

test("detection results always say when they were sampled and whether they are current", () => {
  const p = { ...buildPreviewExitProfile(), partial: false, error: null };
  assert.equal(describeSampling(null, false, "超时"), null);
  assert.deepEqual([describeSampling(p, false, null)?.warn, describeSampling(p, false, null)?.text.startsWith("检测于 ")], [false, true]);
  assert.match(describeSampling(p, true, null)?.text ?? "", /^上次检测 \d{2}:\d{2}$/);
  const stale = describeSampling(p, false, "请求超时");
  assert.match(stale?.text ?? "", /^更新失败 · 显示上次结果 \d{2}:\d{2}$/);
  assert.equal(stale?.warn, true);
  assert.match(describeSampling({ ...p, partial: true }, false, null)?.text ?? "", /^检测未完成/);
  assert.match(describeSampling({ ...p, error: "初始化失败" }, false, "初始化失败")?.text ?? "", /^检测未完成/);
});
