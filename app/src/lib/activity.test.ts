import { test } from "node:test";
import assert from "node:assert/strict";
import {
  connTone,
  connectionAddress,
  planDisconnect,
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

test("a stable prefix does not hide reordered, replaced, removed or newly appended connections", () => {
  const source = ["a", "b", "c", "d", "e"].map((id, i) => conn({ id, startMs: 10, download: i * 100 }));
  const prev = withSpeeds([], source, 0);
  const next = ["a", "b", "e", "c", "f", "g"].map((id) => conn({ id, startMs: id === "c" ? 11 : 10, download: 500 }));
  const rows = withSpeeds(prev, next, 500);
  assert.deepEqual(
    rows.map((row) => row.downBps),
    [1000, 800, 200, null, null, null],
  );
  assert.deepEqual(
    rows.map(({ downBps: _, upBps: __, ...row }) => row),
    next,
  );
  assert.equal(prev[2]?.download, 200);
  assert.equal(prev[2]?.downBps, null);
});

test("steady connection rows are reused only when all fields and rate semantics match", () => {
  const fresh = withSpeeds([], [conn({})], 0);
  const idle = withSpeeds(fresh, [conn({})], 1000);
  assert.notEqual(fresh[0], idle[0]);
  assert.equal(withSpeeds(idle, [conn({})], 1000)[0], idle[0]);
  const changes: LiveConnection = {
    id: "b",
    startMs: 10,
    download: 1,
    upload: 1,
    chains: ["DIRECT"],
    process: "demo",
    host: "example.org",
    port: "80",
    rule: "Domain",
    rulePayload: "example.org",
    inbound: "Test",
    network: "udp",
  };
  for (const [key, value] of Object.entries(changes)) {
    assert.notEqual(withSpeeds(idle, [conn({ [key]: value })], 1000)[0], idle[0], key);
  }
  assert.notEqual(withSpeeds(idle, [conn({})], 10_000)[0], idle[0]);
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
  assert.deepEqual(summarizeConnections(rows), { total: 3, proxy: 2, direct: 1, reject: 0, other: 0, downBps: 55, upBps: 0 });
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
  assert.deepEqual(result[0], { id: "Web", count: 2, proxy: 1, direct: 1, reject: 0, downBps: 400, upBps: 60, download: 100, upload: 90, startMs: 5 });
  assert.equal(groupByProcess(filterConnections(rows, "web", "direct"))[0]?.count, 1);
});

test("connection filters combine process, translated route, host, port and rule across fields", () => {
  const rows = withSpeeds(
    [],
    [
      conn({ id: "one", process: "Safari", rule: "DomainSuffix", rulePayload: "example.com" }),
      conn({ id: "two", process: "Safari Helper", chains: ["DIRECT"] }),
      conn({ id: "three", process: "Mail", network: "udp" }),
    ],
    0,
  );
  assert.deepEqual(
    filterConnections(rows, "  saFaRi   代理  example.com:443  香港  ", null).map((r) => r.id),
    ["one"],
  );
  assert.deepEqual(
    filterConnections(rows, "香港  DomainSuffix(example.com) TCP", null).map((r) => r.id),
    ["one"],
  );
  assert.deepEqual(
    filterConnections(rows, "safari 直连", "direct").map((r) => r.id),
    ["two"],
  );
  assert.deepEqual(filterConnections(rows, "safari udp", null), []);
  assert.deepEqual(filterConnections(rows, "  ", null), rows);
  assert.deepEqual(
    filterLogs([log(1, "warning", "[TCP] Safari timed out"), log(2, "info", "Safari")], "safari TCP", "info").map((e) => e.seq),
    [1],
  );
});

test("disconnect plans freeze exact app matches across pages and never promote filtered results to all", () => {
  const all = withSpeeds(
    [],
    Array.from({ length: 202 }, (_, i) => conn({ id: String(i), startMs: 10 + i, process: i % 2 ? "Browser" : "Browser Helper" })),
    0,
  );
  const matches = filterConnections(all, "browser", "proxy", "Browser");
  const plan = planDisconnect(matches, true);
  assert.equal(plan?.scope, "matches");
  if (plan?.scope !== "matches") throw new Error("expected scoped targets");
  matches.pop();
  assert.equal(plan.targets.length, 101);
  assert.deepEqual(plan.targets[100], { id: "201", startMs: 211 });
  assert.equal(planDisconnect([], true), null);
  assert.equal(planDisconnect(all, true)?.scope, "matches");
  assert.equal(planDisconnect(all, false)?.scope, "all");
  assert.deepEqual(filterConnections(all, "", null, ""), []);
});

test("missing or passthrough routes do not inflate proxy or blocked counts", () => {
  const rows = withSpeeds([], [conn({ chains: [] }), conn({ chains: ["PASS"] }), conn({ chains: ["COMPATIBLE"] })], 0);
  assert.equal(summarizeConnections(rows).other, 3);
  assert.equal(groupByProcess(rows)[0]?.reject, 0);
  assert.equal(filterConnections(rows, "其他", "other").length, 3);
  assert.equal(connectionAddress({ host: "2001:db8::1", port: "443" }), "[2001:db8::1]:443");
  assert.equal(connectionAddress({ host: "", port: "" }), "未知目标");
});
