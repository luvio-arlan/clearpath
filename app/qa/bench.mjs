import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { filterConnections, groupByProcess, sortConnections, withSpeeds } from "../src/lib/activity.ts";
import { matchHost, parseRuleLine } from "../src/lib/rules.ts";
import { optionRows } from "../src/lib/select.ts";
import { buildSections } from "../src/lib/lines.ts";

const count = 5_000;
const lines = Array.from({ length: count }, (_, i) => ({
  name: `Line ${i}`,
  kind: "vless",
  flag: "",
  region: `Region ${i % 32}`,
  delayMs: (47 * i) % 500,
}));
const connections = lines.map((line, i) => ({
  id: String(i),
  host: `example-${i}.test`,
  port: "443",
  process: `app-${i % 100}`,
  inbound: "Tun",
  network: "tcp",
  rule: "Match",
  rulePayload: "",
  chains: i % 3 ? [line.name] : ["DIRECT"],
  upload: i,
  download: i * 5,
  startMs: 1_800_000_000_000 + i,
}));
const before = withSpeeds([], connections, 0);
const after = connections.map((r, i) => ({ ...r, download: r.download + (i % 13) * 4096 }));
const rows = withSpeeds(before, after, 1000);
const reversed = after.toReversed();
const idle = withSpeeds(before, connections, 1000);

function measure(label, fn, expected) {
  for (let i = 0; i < 10; i++) assert.equal(fn(), expected);
  const durations = [];
  for (let i = 0; i < 100; i++) {
    const start = performance.now();
    const size = fn();
    durations.push(performance.now() - start);
    assert.equal(size, expected);
  }
  durations.sort((a, b) => a - b);
  console.log(`${label} p50 ${durations[49].toFixed(2)} ms, p95 ${durations[94].toFixed(2)} ms`);
}

measure("Group 5,000 connections by app and sort", () => sortConnections(groupByProcess(rows), "speed").length, 100);
measure("Compute rates for 5,000 reordered connections", () => withSpeeds(before, reversed, 1000)[0].downBps, ((count - 1) % 13) * 4096);
measure("Refresh 5,000 idle connections", () => withSpeeds(idle, connections, 1000).length, count);
measure(
  "Compute rates, filter and sort 5,000 connections",
  () => sortConnections(filterConnections(withSpeeds(before, after, 1000), "example-", null), "speed").length,
  count,
);
measure("Group and sort 5,000 lines", () => buildSections(lines, "", "delay").total, count);
measure("Search 5,000 lines", () => buildSections(lines, "Region 12", "default").total, 156);

const options = lines.map((line) => ({ value: line.name, hint: line.region }));
const rules = lines.map((_, index) => parseRuleLine(`DOMAIN,route-${index}.example,DIRECT`));
measure("Search 5,000 options by multiple terms", () => optionRows(options, false, "Line 4999").length, 1);
measure("Locate the final rule in 5,000", () => matchHost(rules, "route-4999.example")?.hit?.index, count - 1);
