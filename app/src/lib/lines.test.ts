import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTO_PROBE_INTERVAL_MS,
  RESUME_PROBE_STALE_MS,
  buildSections,
  catalogGroups,
  leafDelay,
  lineOffset,
  lineOrder,
  describeQuota,
  expireLabel,
  formatDelay,
  groupCopy,
  lineHeadline,
  resolveActiveGroup,
  shouldAutoProbe,
  stepLine,
  stripFlag,
  visibleSections,
} from "./lines.ts";
import type { ProxyCatalog, ProxyNode } from "../types/engine.ts";
import type { SubscriptionLive } from "../types/subscription.ts";

const node = (name: string, region: string, delayMs: number | null, kind = "Vless"): ProxyNode => ({
  name,
  kind,
  delayMs,
  flag: region === "日本" ? "🇯🇵" : region === "香港" ? "🇭🇰" : "🌐",
  region,
});

const NODES = [
  node("⚡ 自动测速", "", null, "group"),
  node("🇭🇰 香港 01", "香港", 180),
  node("🇯🇵 东京 01", "日本", 0),
  node("Relay-X", "其他地区", null),
  node("🇯🇵 大阪 02", "日本", 60),
];

test("delays read as short labels", () => {
  assert.deepEqual([null, Number.NaN, Infinity, 0, 86.4].map(formatDelay), ["—", "—", "—", "超时", "86ms"]);
  assert.equal(stripFlag("🇯🇵 东京 01"), "东京 01");
  assert.equal(stripFlag("🇺🇸"), "🇺🇸");
});

test("sections keep subscription order and push unknown regions last", () => {
  const { groups, sections, total } = buildSections(NODES, "", "default");
  assert.deepEqual(
    groups.map((g) => g.name),
    ["⚡ 自动测速"],
  );
  assert.deepEqual(
    sections.map((s) => s.region),
    ["香港", "日本", "其他地区"],
  );
  assert.deepEqual(
    sections[1]?.nodes.map((n) => n.name),
    ["🇯🇵 东京 01", "🇯🇵 大阪 02"],
  );
  assert.equal(total, 4);
});

test("delay sort puts the fastest region and node first, failures last", () => {
  const { sections } = buildSections(NODES, "", "delay");
  assert.equal(sections[0]?.region, "日本");
  assert.deepEqual(
    sections[0]?.nodes.map((n) => n.name),
    ["🇯🇵 大阪 02", "🇯🇵 东京 01"],
  );
});

test("search matches names and regions and hides auto groups", () => {
  const byRegion = buildSections(NODES, "日本", "default");
  assert.equal(byRegion.groups.length, 0);
  assert.equal(byRegion.total, 2);
  assert.equal(buildSections(NODES, "relay", "default").total, 1);
  assert.equal(buildSections([node("a", "London", 33)], "london", "default").total, 1);
});

test("quota and expiry come from the provider's user info", () => {
  const now = Date.UTC(2026, 11, 8);
  const q = describeQuota({ upload: 10, download: 40, total: 200, expire: now / 1000 + 86_400 * 12 }, now);
  assert.ok(q);
  assert.deepEqual([q.used, q.remaining, q.pct, q.expireDays], [50, 150, 25, 12]);
  assert.equal(describeQuota({ upload: 0, download: 0, total: 100, expire: now + 5000 }, now)?.expireDays, 1);
  assert.equal(describeQuota({ upload: 1, download: 1, total: 0 }, now), null);
  assert.deepEqual([null, 0, 1, 30].map(expireLabel), ["未提供到期日", "已到期", "24 小时内到期", "30 天后到期"]);
});

test("headline names the real exit node and how it was chosen", () => {
  const live: SubscriptionLive = {
    profileId: "p",
    profileName: "家宽订阅",
    nodeCount: 42,
    userInfo: null,
    mihomoConnected: true,
    selected: "⚡ 自动测速",
    proxyName: "🇯🇵 大阪 02",
    proxyFlag: "🇯🇵",
  };
  assert.deepEqual(lineHeadline(live), { cc: "JP", title: "大阪 02", subtitle: "自动选择 · 家宽订阅" });
  assert.equal(lineHeadline({ ...live, selected: "🇯🇵 大阪 02" }).subtitle, "手动选择 · 家宽订阅");
  assert.deepEqual(lineHeadline({ ...live, mihomoConnected: false }), {
    cc: null,
    title: "家宽订阅",
    subtitle: "42 条线路 · 开启代理后生效",
  });
});

test("multi-group catalog resolves active group and keeps DIRECT option in groups strip", () => {
  const catalog: ProxyCatalog = {
    connected: true,
    group: "Proxy",
    now: "HK-1",
    leaf: "HK-1",
    nodes: [node("HK-1", "香港", 50)],
    groups: [
      { name: "Proxy", now: "HK-1", leaf: "HK-1", nodes: [node("HK-1", "香港", 50)] },
      { name: "AI", now: "DIRECT", leaf: null, nodes: [node("DIRECT", "", null, "direct"), node("US-1", "美国", 180)] },
    ],
  };
  assert.equal(catalogGroups(catalog).length, 2);
  const ai = resolveActiveGroup(catalog, "AI");
  assert.equal(ai?.name, "AI");
  const { groups, total } = buildSections(ai?.nodes ?? [], "", "default");
  assert.deepEqual(
    groups.map((g) => g.name),
    ["DIRECT"],
  );
  assert.equal(total, 1);
});

test("primary nodes can travel only once while legacy catalogs still work", () => {
  const nodes = [node("line", "日本", 32)];
  const base = { connected: true, group: "main", now: "line", leaf: "line" };
  for (const catalog of [
    { ...base, groups: [{ ...base, name: "main", nodes }] },
    { ...base, nodes },
  ]) {
    assert.equal(leafDelay(catalog), 32);
    assert.equal(resolveActiveGroup(catalog, null)?.nodes, nodes);
  }
});

test("virtualized lines cover all 5,000 nodes at both desktop sizes without rendering distant rows", () => {
  const nodes = Array.from({ length: 5000 }, (_, i) => node(String(i), String(Math.floor(i / 250)), i));
  const { sections } = buildSections(nodes, "", "default");
  for (const [row, gap] of [
    [38, 12],
    [40, 16],
  ] as const) {
    const { height } = visibleSections(sections, 0, 400, row, gap);
    assert.equal(height, 5000 * (row + 2) + 20 * 24 + 19 * gap);
    const seen = new Set();
    for (let top = 0; top < height; top += 350) {
      const { visible } = visibleSections(sections, top, 400, row, gap);
      const rows = visible.flatMap((s) => s.nodes);
      assert.ok(rows.length > 0 && rows.length < 35);
      for (const n of rows) seen.add(n.name);
    }
    assert.equal(seen.size, 5000);
  }
});

test("keyboard order follows the screen and stops at both ends", () => {
  const view = buildSections(NODES, "", "default");
  assert.deepEqual(lineOrder(view), ["⚡ 自动测速", "🇭🇰 香港 01", "🇯🇵 东京 01", "🇯🇵 大阪 02", "Relay-X"]);
  assert.deepEqual(lineOrder(buildSections(NODES, "日本", "default")), ["🇯🇵 东京 01", "🇯🇵 大阪 02"]);
  assert.equal(stepLine("ArrowDown", 0, 5), 1);
  assert.equal(stepLine("ArrowDown", 4, 5), 4);
  assert.equal(stepLine("ArrowUp", 0, 5), 0);
  assert.equal(stepLine("Home", 3, 5), 0);
  assert.equal(stepLine("End", 0, 5), 4);
  assert.equal(stepLine("Tab", 0, 5), null);
  assert.equal(stepLine("ArrowDown", -1, 0), null);
});

test("scrolling to an unmounted line lands where the virtual list will render it", () => {
  const nodes = Array.from({ length: 5000 }, (_, i) => node(`Line ${i}`, `Region ${i % 20}`, null));
  const { sections } = buildSections(nodes, "", "default");
  for (const [row, gap] of [
    [38, 12],
    [40, 16],
  ] as const) {
    for (const name of ["Line 0", "Line 2517", "Line 4999"]) {
      const offset = lineOffset(sections, name, row, gap);
      assert.ok(offset != null, name);
      const { visible } = visibleSections(sections, offset - 180, 400, row, gap);
      const hit = visible.find((s) => s.nodes.some((n) => n.name === name));
      assert.ok(hit, `${name} is mounted after scrolling`);
      assert.equal(hit.start + 26 + (hit.first + hit.nodes.findIndex((n) => n.name === name)) * (row + 2), offset);
    }
    assert.equal(lineOffset(sections, "missing", row, gap), null);
  }
});

test("group copy hides emoji and explains built-in strategies", () => {
  assert.deepEqual(groupCopy("⚡ 自动测速"), { title: "自动选择", hint: "优先低延迟", intent: "auto" });
  assert.equal(groupCopy("故障转移").hint, "断线自动切换");
  assert.equal(groupCopy("DIRECT").title, "直连");
  assert.equal(groupCopy("🤖 AI 专线").title, "AI 专线");
  assert.equal(groupCopy("🤖 AI 专线").intent, "ai");
});

test("leafDelay reads the real outbound line, independent of VPS node selection", () => {
  const auto = { name: "Auto", now: "San Jose", leaf: "San Jose", nodes: [node("San Jose", "美国", 245), node("LA", "美国", 180)] };
  const c: ProxyCatalog = { connected: true, group: "Proxy", now: "Auto", leaf: "San Jose", nodes: [node("Auto", "", null, "group")], groups: [auto] };
  assert.equal(leafDelay(c), 245);
  const live = { profileId: "a", profileName: "a", nodeCount: 2, userInfo: null, mihomoConnected: true, selected: "Auto", proxyName: c.leaf, proxyFlag: "" };
  assert.equal(leafDelay(c, { ...live, delayMs: 96 }), 96);
  assert.equal(leafDelay(c, { ...live, delayMs: null }), null);
  assert.equal(leafDelay(c, { ...live, delayMs: 0 }), 0);
  assert.equal(leafDelay(c, { ...live, proxyName: "LA", delayMs: 96 }), 245);
  assert.equal(leafDelay({ ...c, leaf: "LA" }), 180);
  assert.equal(leafDelay({ ...c, connected: false }), null);
  assert.equal(leafDelay({ ...c, groups: [{ ...auto, nodes: [node("San Jose", "美国", 0)] }] }), null);
});

test("shouldAutoProbe refreshes on first load, interval expiry, and focus resume without overlapping", () => {
  assert.equal(shouldAutoProbe({ connected: true, hidden: false, busy: false, lastProbedAt: 0, now: 1_000 }), true);
  assert.equal(shouldAutoProbe({ connected: false, hidden: false, busy: false, lastProbedAt: 0, now: 1_000 }), false);
  assert.equal(shouldAutoProbe({ connected: true, hidden: true, busy: false, lastProbedAt: 0, now: 1_000 }), false);
  assert.equal(shouldAutoProbe({ connected: true, hidden: false, busy: true, lastProbedAt: 0, now: 1_000 }), false);
  assert.equal(shouldAutoProbe({ connected: true, hidden: false, busy: false, lastProbedAt: 10_000, now: 10_000 + AUTO_PROBE_INTERVAL_MS - 1 }), false);
  assert.equal(shouldAutoProbe({ connected: true, hidden: false, busy: false, lastProbedAt: 10_000, now: 10_000 + AUTO_PROBE_INTERVAL_MS }), true);
  assert.equal(
    shouldAutoProbe({
      connected: true,
      hidden: false,
      busy: false,
      lastProbedAt: 10_000,
      now: 10_000 + RESUME_PROBE_STALE_MS,
      minIntervalMs: RESUME_PROBE_STALE_MS,
    }),
    true,
  );
});

test("a backward clock adjustment cannot postpone line checks indefinitely", () => {
  assert.equal(shouldAutoProbe({ connected: true, hidden: false, busy: false, lastProbedAt: 90_000, now: 5_000 }), true);
});
