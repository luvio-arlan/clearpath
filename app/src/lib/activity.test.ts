import { test } from "node:test";
import assert from "node:assert/strict";
import {
  activityPage,
  connTone,
  filterConnections,
  filterLogs,
  groupByProcess,
  formatDuration,
  mergeLogs,
  routePath,
  ruleText,
  sortConnections,
  summarizeConnections,
  withSpeeds,
  type ConnRow,
} from "./activity.ts";
import type { KernelLogEntry, LiveConnection } from "../types/activity.ts";

const conn = (patch: Partial<LiveConnection>): LiveConnection => ({
  id: "a",
  host: "example.com",
  port: "443",
  network: "tcp",
  inbound: "Tun",
  process: "",
  rule: "Match",
  rulePayload: "",
  chains: ["🇭🇰 香港 01", "🚀 节点选择"],
  upload: 0,
  download: 0,
  startMs: 0,
  ...patch,
});

const log = (seq: number, level: KernelLogEntry["level"], message = `m${seq}`): KernelLogEntry => ({ seq, ts: 0, level, message });

test("unknown rates stay distinct from idle traffic and counter resets", () => {
  const first = withSpeeds([], [conn({ download: 1000, upload: 100 })], 0);
  assert.deepEqual([first[0]?.downBps, first[0]?.upBps], [null, null]);
  assert.equal(summarizeConnections(first).downBps, null);
  assert.equal(groupByProcess(first)[0]?.upBps, null);
  const idle = withSpeeds(first, [conn({ download: 1000, upload: 100 })], 1000);
  assert.equal(summarizeConnections(idle).downBps, 0);
  assert.equal(groupByProcess(idle)[0]?.upBps, 0);
  const next = withSpeeds(first, [conn({ download: 3000, upload: 50 }), conn({ id: "b", download: 900 })], 500);
  assert.deepEqual(
    next.map((r) => [r.id, r.downBps, r.upBps]),
    [
      ["a", 4000, null],
      ["b", null, null],
    ],
  );
});

test("reused ids, clock changes and long sampling gaps have unknown rates", () => {
  const prev = withSpeeds([], [conn({ startMs: 1 })], 0);
  for (const [startMs, elapsed] of [
    [2, 1000],
    [1, 0],
    [1, -1],
    [1, 60_000],
  ] as const) {
    const [row] = withSpeeds(prev, [conn({ startMs, download: 100, upload: 50 })], elapsed);
    assert.deepEqual([row?.downBps, row?.upBps], [null, null]);
  }
});

test("tone, route path and rule text read like the rest of the proxy page", () => {
  assert.equal(connTone(["DIRECT"]), "direct");
  assert.equal(connTone(["REJECT-DROP"]), "reject");
  assert.equal(connTone(["HK", "Proxy"]), "proxy");
  assert.equal(routePath(["DIRECT"]), "直连");
  assert.equal(routePath(["🇭🇰 香港 01", "🚀 节点选择"]), "节点选择 → 香港 01");
  assert.equal(routePath(["DIRECT", "🎯 全球直连"]), "全球直连 → 直连");
  assert.equal(ruleText({ rule: "DomainSuffix", rulePayload: "google.com" }), "DomainSuffix(google.com)");
  assert.equal(ruleText({ rule: "Match", rulePayload: "" }), "兜底规则");
  assert.equal(ruleText({ rule: "", rulePayload: "" }), "未匹配规则");
});

test("IPv4-only direct routes have the same counts, labels and filters as DIRECT", () => {
  const chains = [" direct-v4 ", "Local"];
  const rows = withSpeeds([], [conn({ chains, network: "udp" })], 0);
  assert.equal(connTone(chains), "direct");
  assert.equal(connTone(["Indirect relay"]), "proxy");
  assert.equal(connTone(["Reject-US"]), "proxy");
  assert.equal(routePath(chains), "Local → 直连");
  assert.equal(summarizeConnections(rows).direct, 1);
  assert.equal(groupByProcess(rows)[0]?.direct, 1);
  assert.equal(filterConnections(rows, "UDP", "direct").length, 1);
  assert.equal(filterConnections(rows, "直连", "direct").length, 1);
  assert.equal(filterConnections(rows, "兜底规则", null).length, 1);
});

test("all activity rows remain reachable with bounded pages, even after the results shrink", () => {
  const rows = Array.from({ length: 5001 }, (_, i) => i);
  const seen: number[] = [];
  for (let index = 0; seen.length < rows.length; index++) {
    const { page, start, end } = activityPage(rows.length, index);
    assert.equal(page, index);
    assert.ok(start < end && end - start <= 100);
    seen.push(...rows.slice(start, end));
  }
  assert.deepEqual(seen, rows);
  assert.deepEqual(activityPage(7, 42), { page: 0, start: 0, end: 7 });
  assert.deepEqual(activityPage(0, 1), { page: 0, start: 0, end: 0 });
});

test("filter matches host, process, rule and chain; tone narrows; sorts are stable", () => {
  const rows: ConnRow[] = [
    { ...conn({ id: "1", host: "api.openai.com", startMs: 1, download: 10 }), downBps: 5, upBps: 0 },
    { ...conn({ id: "2", host: "qq.com", chains: ["DIRECT"], process: "WeChat", startMs: 3 }), downBps: 50, upBps: 0 },
    { ...conn({ id: "3", host: "b.com", rulePayload: "openai", startMs: 2, download: 99 }), downBps: 0, upBps: 0 },
  ];
  assert.deepEqual(
    filterConnections(rows, "OPENAI", null).map((r) => r.id),
    ["1", "3"],
  );
  assert.deepEqual(
    filterConnections(rows, "wechat", null).map((r) => r.id),
    ["2"],
  );
  assert.deepEqual(
    filterConnections(rows, "香港", "proxy").map((r) => r.id),
    ["1", "3"],
  );
  assert.deepEqual(
    filterConnections(rows, "", "direct").map((r) => r.id),
    ["2"],
  );
  assert.deepEqual(
    sortConnections(rows, "recent").map((r) => r.id),
    ["2", "3", "1"],
  );
  assert.deepEqual(
    sortConnections(rows, "speed").map((r) => r.id),
    ["2", "1", "3"],
  );
  assert.deepEqual(
    sortConnections(rows, "traffic").map((r) => r.id),
    ["3", "1", "2"],
  );
  assert.deepEqual(summarizeConnections(rows), { total: 3, proxy: 2, direct: 1, reject: 0, downBps: 55, upBps: 0 });
});

test("durations stay compact", () => {
  assert.equal(formatDuration(400), "刚刚");
  assert.equal(formatDuration(42_000), "42s");
  assert.equal(formatDuration(185_000), "3m05s");
  assert.equal(formatDuration(3_720_000), "1h02m");
  assert.equal(formatDuration(97_200_000), "1d3h");
});

test("logs merge by sequence, stay bounded and filter by minimum level", () => {
  const buf = mergeLogs([], [log(1, "info"), log(2, "debug")]);
  const same = mergeLogs(buf, [log(2, "debug")]);
  assert.equal(same, buf);
  const capped = mergeLogs(buf, [log(3, "error"), log(4, "warning")], 3);
  assert.deepEqual(
    capped.map((e) => e.seq),
    [2, 3, 4],
  );
  assert.deepEqual(
    filterLogs(capped, "", "warning").map((e) => e.seq),
    [3, 4],
  );
  assert.deepEqual(
    filterLogs(capped, "M3", "debug").map((e) => e.seq),
    [3],
  );
});

test("process summary groups exact names, retains unknowns, and aggregates only the visible connections", () => {
  const rows = withSpeeds(
    [],
    [
      conn({ process: "Web", download: 100, startMs: 1 }),
      conn({ process: "Web", upload: 90, startMs: 5, chains: ["DIRECT"] }),
      conn({ process: "WebHelper", upload: 120 }),
      conn({ process: "", upload: 1, chains: ["REJECT"] }),
    ],
    0,
  );
  const [web, webDirect] = rows;
  assert.ok(web && webDirect);
  web.downBps = 400;
  webDirect.upBps = 60;
  const result = sortConnections(groupByProcess(rows), "traffic");
  assert.deepEqual(
    result.map((g) => g.id),
    ["Web", "WebHelper", ""],
  );
  assert.deepEqual(result[0], { id: "Web", count: 2, proxy: 1, direct: 1, downBps: 400, upBps: 60, download: 100, upload: 90, startMs: 5 });
  assert.equal(groupByProcess(filterConnections(rows, "web", "direct"))[0]?.count, 1);
});
