import { test } from "node:test";
import assert from "node:assert/strict";
import { appendSample, currentSession, isFreshSample, MIN_SCALE_BPS, mergeTrafficSeries, SESSION_GAP_MS, vpsTraffic } from "./trafficChart.ts";
import {
  axisValue,
  binPairs,
  buildRuns,
  buildSeriesGeometry,
  clampLag,
  flatWindow,
  glideDuration,
  glideHeights,
  medianInterval,
  nearestByTs,
  nextScale,
  reconcileAnchor,
  resolveAnchor,
  niceCeil,
  scaleRatio,
  shouldSnapEnd,
  smoothLag,
  stabilizeTarget,
  stepInspectIndex,
  visibleSpan,
  windowPeak,
} from "./timeSeries.ts";
import { placeFloating } from "./floating.ts";

const pt = (ts: number, down = 0, up = 0) => ({ ts, down, up });

test("native chart movement stops at the growing edge, latest sample and gaps", () => {
  assert.equal(glideDuration(0, 4_000, 1_000, 60_000), 0);
  assert.equal(glideDuration(60_800, 64_000, 1_000, 60_000), 200);
  assert.equal(glideDuration(61_000, 64_000, 1_000, 60_000), 1_500);
  assert.equal(glideDuration(63_900, 64_000, 1_000, 60_000), 100);
  assert.equal(glideDuration(64_001, 64_000, 1_000, 60_000), 0);
  const runs = [
    [
      { x: 0, y: 4 },
      { x: 10, y: 8 },
      { x: 20, y: 4 },
    ],
    [
      { x: 40, y: 4 },
      { x: 50, y: 4 },
    ],
  ];
  assert.equal(glideHeights(runs, 5, 42, 1000), null);
  assert.equal(glideHeights(runs, 5, 9, Infinity), null);
  const heights = glideHeights(runs, 0, 20, 1000);
  assert.ok(heights);
  assert.deepEqual(
    heights.map(({ offset, y }) => [offset, y]),
    [
      [0, 4],
      [0.5, 8],
      [1, 4],
    ],
  );
  assert.ok(glideHeights(runs, 40, 50, 1000)?.every(({ y }) => y === 4));
});

test("a stationary chart needs complete, gap-free coverage on every series", () => {
  const rows = Array.from({ length: 70 }, (_, i) => pt(i * 1000, 0, 9));
  const series = [{ value: (r: ReturnType<typeof pt>) => r.down }, { value: (r: ReturnType<typeof pt>) => r.up }];
  const flat = (data: typeof rows) => flatWindow(data, series, 5_500, 3500);
  assert.ok(flat(rows));
  assert.ok(flat([pt(0, 100), ...rows.slice(1)]));
  assert.ok(!flat(rows.slice(6)));
  assert.ok(!flat([...rows.slice(0, 5), pt(5000, 1, 9), ...rows.slice(6)]));
  assert.ok(!flat([...rows, pt(70_000, 0, 10)]));
  assert.ok(!flat([...rows, pt(70_000, Number.NaN, 9)]));
  assert.ok(!flat([...rows, pt(73_000, 0, 9)]));
  assert.ok(!flat([...rows, pt(69_000, 0, 9)]));
  for (const missing of [null, undefined]) {
    assert.ok(!flatWindow(rows, [{ value: (row) => (row.ts === 9000 ? missing : row.up) }], 5_500, 3500));
  }
});

test("sqrt scale lifts small values and clamps above max", () => {
  assert.equal(scaleRatio(25, 100), 0.5);
  assert.equal(scaleRatio(400, 100), 1);
  assert.equal(scaleRatio(5, 0), 0);
  assert.equal(scaleRatio(Number.NaN, 100), 0);
});

test("series geometry follows the time axis and closes areas to the baseline", () => {
  const samples = Array.from({ length: 12 }, (_, i) => pt(1000 + i * 1000, i * 200_000, i * 9_000));
  const runs = buildRuns(samples, (p) => p.down, 3500);
  const max = nextScale(2_200_000, null, MIN_SCALE_BPS);
  const g = buildSeriesGeometry(
    runs,
    (ts) => (ts - 1000) / 100,
    (v) => 60 - scaleRatio(v, max) * 56,
    60,
  );
  assert.equal(g.runs.length, 1);
  assert.ok(g.runs[0]?.every((p) => p.y <= 60 && p.y >= 0));
  assert.ok(g.svg().area.endsWith("Z"));
  assert.equal(g.runs[0]?.[0]?.x, 0);
  assert.equal(g.runs[0]?.[11]?.x, 110);
});

test("runs break on null and long gaps, and bridge only across unobserved samples", () => {
  type R = { ts: number; v: number | null | undefined };
  const rows: R[] = [
    { ts: 0, v: 1 },
    { ts: 1, v: 2 },
    { ts: 2, v: undefined },
    { ts: 3, v: 3 },
    { ts: 4, v: null },
    { ts: 5, v: 4 },
    { ts: 99, v: 5 },
  ];
  const runs = buildRuns(rows, (r) => r.v, 10);
  assert.deepEqual(
    runs.map((r) => r.pts.map((p) => p.ts)),
    [[0, 1], [3], [5], [99]],
  );
  assert.deepEqual(
    runs.map((r) => r.bridged),
    [false, true, false, false],
  );
  const g = buildSeriesGeometry(
    runs,
    (ts) => ts,
    (v) => v,
    0,
  );
  const { bridges, line } = g.svg();
  assert.match(bridges, /^M 1\.0 2\.0 L 3\.0 3\.0$/);
  assert.ok(line.includes("h 0.01"), "single-sample runs stay visible as a dot");
  assert.equal(line.split("M").length - 1, 4);
});

test("axis labels invert the scale and sampling cadence is detected from the median", () => {
  assert.equal(axisValue(0.5, 400, "sqrt"), 100);
  assert.equal(axisValue(0.5, 400, "linear"), 200);
  assert.equal(medianInterval([pt(0), pt(1000), pt(2000), pt(17_000), pt(18_000)]), 1000);
  assert.equal(medianInterval([pt(0)]), 1000);
});

test("24h bins average each series and keep all-empty bins as gaps", () => {
  const rows = [
    { ts: 0, a: 100, b: 300 },
    { ts: 60_000, a: 200, b: null },
    { ts: 600_000, a: null, b: null },
    { ts: 1_200_000, a: 50, b: 80 },
  ];
  assert.deepEqual(binPairs(rows, 600_000), [
    { ts: 30_000, a: 150, b: 300 },
    { ts: 600_000, a: null, b: null },
    { ts: 1_200_000, a: 50, b: 80 },
  ]);
});

test("append drops out-of-order samples, trims the window and recovers from clock rollback", () => {
  let s = appendSample([], pt(1000, 5, 1), 3000);
  s = appendSample(s, pt(2000, -4, Number.NaN), 3000);
  assert.deepEqual(s[1], pt(2000, 0, 0));
  const same = appendSample(s, pt(1500), 3000);
  assert.equal(same, s);
  s = appendSample(s, pt(5000), 3000);
  assert.deepEqual(
    s.map((p) => p.ts),
    [2000, 5000],
  );
  assert.deepEqual(
    appendSample(s, pt(-60_000), 3000).map((p) => p.ts),
    [-60_000],
  );
});

test("merge keeps the live stream and fills only uncovered gaps from poll history", () => {
  const live = [pt(10_000), pt(11_000), pt(12_000), pt(30_000), pt(31_000)];
  const history = [pt(2_000, 1), pt(11_500, 2), pt(20_000, 3), pt(29_000, 4), pt(40_000, 5)];
  const merged = mergeTrafficSeries(history, live);
  assert.deepEqual(
    merged.map((p) => p.ts),
    [2_000, 10_000, 11_000, 12_000, 20_000, 30_000, 31_000, 40_000],
  );
  assert.equal(mergeTrafficSeries(history, []), history);
  assert.equal(mergeTrafficSeries([], live), live);
});

test("scale rounds to 1/2/5 steps and only shrinks after the peak falls well below it", () => {
  assert.equal(niceCeil(1300), 2000);
  assert.equal(niceCeil(4_100_000), 5_000_000);
  assert.equal(niceCeil(0), 1);
  assert.equal(nextScale(0, null, MIN_SCALE_BPS), niceCeil(MIN_SCALE_BPS));
  const big = nextScale(4_000_000, null, MIN_SCALE_BPS);
  assert.equal(big, 5_000_000);
  assert.equal(nextScale(2_000_000, big), big);
  assert.ok(nextScale(300_000, big) < big);
  assert.equal(nextScale(9_000_000, big), 10_000_000);
});

test("window peak and nearest sample look only at the requested range", () => {
  const s = [pt(0, 900), pt(1000, 50), pt(2000, 70), pt(3000, 20)];
  assert.equal(
    windowPeak(s, 1000, (p) => p.down),
    70,
  );
  assert.equal(nearestByTs(s, 1400), 1);
  assert.equal(nearestByTs(s, 1600), 2);
  assert.equal(nearestByTs(s, 99_999), 3);
  assert.equal(nearestByTs([], 3), -1);
});

test("inspection stays on the same sample while old samples are trimmed", () => {
  const rows = [pt(1000, 1), pt(2000, 2), pt(3000, 3), pt(4000, 4)];
  assert.equal(resolveAnchor(rows, 3000)?.index, 2);
  const trimmed = [...rows.slice(1), pt(5000, 5)];
  assert.equal(reconcileAnchor(trimmed, 3000, 4000), 3000);
  assert.deepEqual(resolveAnchor(trimmed, 3000), { index: 1, row: rows[2] });
  assert.equal(reconcileAnchor(trimmed, 1000, 4000), null, "a trimmed sample ends the inspection");
  assert.equal(reconcileAnchor(rows, 3000, 9000), null, "a clock rollback or source switch ends the inspection");
  assert.equal(reconcileAnchor([pt(3000, 3)], 3000, 3000), null);
  assert.equal(resolveAnchor(rows, 2500), null);
  assert.equal(resolveAnchor(rows, null), null);
  assert.equal(resolveAnchor([], 1000), null);
});

test("keyboard inspection starts at the newest visible sample and stops at the edges", () => {
  const rows = [pt(1000, 1), pt(2000, 2), pt(3000, 3), pt(4000, 4)];
  const span = visibleSpan(rows, 1500, 3500);
  assert.deepEqual(span, [1, 2]);
  assert.deepEqual(visibleSpan(rows, 1000, 4000), [0, 3]);
  assert.equal(visibleSpan(rows, 4001, 5000), null);
  assert.equal(visibleSpan(rows, 2100, 2900), null);
  assert.equal(visibleSpan(rows, Number.NaN, 5000), null);
  assert.equal(visibleSpan([], 0, 1), null);
  assert.ok(span);
  assert.equal(stepInspectIndex(-1, -1, span), 2);
  assert.equal(stepInspectIndex(2, 1, span), 2);
  assert.equal(stepInspectIndex(2, -1, span), 1);
  assert.equal(stepInspectIndex(1, -1, span), 1);
});

test("floating menu flips above when the anchor is near the bottom", () => {
  const vp = { width: 800, height: 600 };
  const below = placeFloating({ top: 100, left: 40, width: 120, height: 32 }, vp, { minWidth: 180, contentHeight: 200 });
  assert.equal(below.side, "bottom");
  assert.equal(below.top, 138);
  assert.equal(below.width, 180);
  const above = placeFloating({ top: 540, left: 700, width: 120, height: 32 }, vp, { contentHeight: 200 });
  assert.equal(above.side, "top");
  assert.equal(above.top, 540 - 6 - 200);
  assert.ok(above.left + above.width <= 792);
});

test("live chart keeps only the latest connection so a restart redraws from the left", () => {
  const pt = (ts: number) => ({ ts, down: 1, up: 1 });
  const old = [pt(0), pt(1_000), pt(2_000)];
  const fresh = [pt(2_000 + SESSION_GAP_MS + 1), pt(3_000 + SESSION_GAP_MS + 1)];
  assert.deepEqual(currentSession([...old, ...fresh]), fresh);
  const hiccup = [...old, pt(8_000), pt(9_000)];
  assert.equal(currentSession(hiccup), hiccup);
  assert.deepEqual(currentSession([]), []);
});

test("live chart snaps on reopen jumps and clamps lag against wide startup gaps", () => {
  assert.equal(clampLag(1_000), 2_000);
  assert.equal(clampLag(45_000), 9_000);
  assert.equal(clampLag(0), 2_000);
  assert.equal(shouldSnapEnd(10_000, 11_200, 2_000, 60_000), false);
  assert.equal(shouldSnapEnd(10_000, 25_000, 2_000, 60_000), true);
  assert.equal(shouldSnapEnd(10_000, 9_500, 2_000, 60_000), true);
  assert.equal(shouldSnapEnd(10_000, 10_500, 2_000, 60_000, true), true);
  assert.equal(smoothLag(0, 2_000, 16), 2_000);
  const eased = smoothLag(2_000, 2_600, 16);
  assert.ok(eased > 2_000 && eased < 2_010, `lag step ${eased} must ease gently without exceeding frame dt`);
  assert.equal(stabilizeTarget(10_000, 9_920, 2_000, 60_000), 10_000);
  assert.equal(stabilizeTarget(10_000, 9_000, 2_000, 60_000), 9_000);
});

test("a future or expired throughput sample cannot appear as the current speed", () => {
  assert.equal(isFreshSample(8_000, 1_000), false);
  assert.equal(isFreshSample(1_000, 4_500), true);
  assert.equal(isFreshSample(1_000, 4_501), false);
});

test("a missed panel reading breaks the graph even for a single poll and preserves true zero speeds", () => {
  const sample = (ts: number, xuiConnected?: boolean) => ({ ts, xuiConnected, vpsDownBps: 0, vpsUpBps: 50 });
  const rows = vpsTraffic([sample(0), sample(1000, false), sample(2000, true)]);
  assert.deepEqual(rows, [pt(0, 0, 50), { ts: 1000, down: null, up: null }, pt(2000, 0, 50)]);
  assert.equal(buildRuns(rows, (r) => r.down, 3500).length, 2);
  assert.deepEqual(vpsTraffic([sample(5000, false)]), []);
});
