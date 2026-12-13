import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCurveSegments,
  describeIncidentBadge,
  describeNodeState,
  formatDurationMs,
  formatUptimePct,
  keepReportAfterFailure,
} from "./stability.ts";
import { buildPreviewStabilityReport } from "./preview.ts";
import type { StabilityCurvePoint } from "../types/telemetry";

test("stability formatters handle durations, uptime precision, and state badges", () => {
  assert.equal(formatDurationMs(0), "0m");
  assert.equal(formatDurationMs(42_000), "42s");
  assert.equal(formatDurationMs(7 * 60_000 + 15_000), "7m 15s");
  assert.equal(formatDurationMs(3 * 3_600_000 + 12 * 60_000), "3h 12m");
  assert.equal(formatDurationMs(6 * 86_400_000 + 11 * 3_600_000), "6d 11h");

  assert.equal(formatUptimePct(null), "--");
  assert.equal(formatUptimePct(100), "100%");
  assert.equal(formatUptimePct(99.82), "99.82%");

  assert.equal(describeNodeState("offline").badgeStatus, "critical");
  assert.equal(describeNodeState("degraded").badgeStatus, "degraded");
  assert.equal(describeNodeState("online").badgeStatus, "optimal");
  assert.equal(describeIncidentBadge("ongoing", "offline").label, "断线进行中");
  assert.equal(describeIncidentBadge("interrupted_by_exit", "offline").label, "退出前未恢复");
});

test("buildCurveSegments breaks curve on offline and sleep gaps without bridging across outages", () => {
  const points: StabilityCurvePoint[] = [
    { ts: 1, observed: true, state: "online", avgRttMs: 120, p95RttMs: 130, lossPct: 0, outageCount: 0 },
    { ts: 2, observed: true, state: "degraded", avgRttMs: 145, p95RttMs: 160, lossPct: 10, outageCount: 0 },
    { ts: 3, observed: true, state: "offline", avgRttMs: null, p95RttMs: null, lossPct: 100, outageCount: 1 },
    { ts: 4, observed: true, state: "offline", avgRttMs: null, p95RttMs: null, lossPct: 100, outageCount: 0 },
    { ts: 5, observed: true, state: "online", avgRttMs: 118, p95RttMs: 128, lossPct: 0, outageCount: 0 },
    { ts: 6, observed: false, state: null, avgRttMs: null, p95RttMs: null, lossPct: 0, outageCount: 0 },
    { ts: 7, observed: true, state: "online", avgRttMs: 121, p95RttMs: null, lossPct: 0, outageCount: 0 },
  ];

  const segs = buildCurveSegments(points);
  assert.deepEqual(segs.primarySegments, [[0, 1], [4], [6]]);
  assert.deepEqual(segs.secondarySegments, [[0, 1], [4]]);
  assert.deepEqual(segs.unobservedBridges, [[4, 6]]);
  assert.deepEqual(segs.outageRanges, [[2, 3]]);
  assert.deepEqual(segs.degradedIndices, [1]);
});

test("buildPreviewStabilityReport generates valid multi-range demo payloads", () => {
  for (const range of ["24h", "7d", "30d", "all"] as const) {
    const report = buildPreviewStabilityReport("demo-la", range, 1_700_000_000_000);
    assert.equal(report.range, range);
    assert.ok(report.statusBars.length >= 48);
    assert.equal(report.curve.length, report.statusBars.length);
    assert.ok(report.incidents.length >= 1);
    assert.ok((report.summary.uptimePct ?? 0) > 90);
  }
});

test("a failed reload only keeps the report that matches the requested node and range", () => {
  const day = buildPreviewStabilityReport("n1", "24h");
  assert.equal(keepReportAfterFailure(day, "n1", "24h"), day);
  assert.equal(keepReportAfterFailure(day, "n1", "7d"), null);
  assert.equal(keepReportAfterFailure(day, "n2", "24h"), null);
  assert.equal(keepReportAfterFailure(null, "n1", "24h"), null);
});
