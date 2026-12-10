import { test } from "node:test";
import assert from "node:assert/strict";
import {
  appendSample,
  buildTrafficPaths,
  MIN_SCALE_BPS,
  mergeTrafficSeries,
  nearestByTs,
  nextScale,
  niceCeil,
  scaleRatio,
  trafficLayout,
  windowPeak,
} from "./trafficChart.ts";
import { placeFloating } from "./floating.ts";

const pt = (ts: number, down = 0, up = 0) => ({ ts, down, up });

test("sqrt scale lifts small values and clamps above max", () => {
  assert.equal(scaleRatio(25, 100), 0.5);
  assert.equal(scaleRatio(400, 100), 1);
  assert.equal(scaleRatio(5, 0), 0);
  assert.equal(scaleRatio(Number.NaN, 100), 0);
});

test("download stays above the midline and upload below it on a time axis", () => {
  const samples = Array.from({ length: 12 }, (_, i) => pt(1000 + i * 1000, i * 200_000, i * 9_000));
  const layout = trafficLayout(120);
  const g = buildTrafficPaths(samples, (ts) => (ts - 1000) / 100, layout, nextScale(2_200_000, null), MIN_SCALE_BPS);
  assert.ok(g.down.every((p) => p.y <= layout.mid && p.y >= 0));
  assert.ok(g.up.every((p) => p.y >= layout.mid && p.y <= 120));
  assert.ok(g.downArea.endsWith("Z") && g.upArea.endsWith("Z"));
  assert.equal(g.down[0].x, 0);
  assert.equal(g.down[11].x, 110);
});

test("append drops out-of-order samples, trims the window and recovers from clock rollback", () => {
  let s = appendSample([], pt(1000, 5, 1), 3000);
  s = appendSample(s, pt(2000, -4, Number.NaN), 3000);
  assert.deepEqual(s[1], pt(2000, 0, 0));
  const same = appendSample(s, pt(1500), 3000);
  assert.equal(same, s);
  s = appendSample(s, pt(5000), 3000);
  assert.deepEqual(s.map((p) => p.ts), [2000, 5000]);
  assert.deepEqual(appendSample(s, pt(-60_000), 3000).map((p) => p.ts), [-60_000]);
});

test("merge keeps the live stream and fills only uncovered gaps from poll history", () => {
  const live = [pt(10_000), pt(11_000), pt(12_000), pt(30_000), pt(31_000)];
  const history = [pt(2_000, 1), pt(11_500, 2), pt(20_000, 3), pt(29_000, 4), pt(40_000, 5)];
  const merged = mergeTrafficSeries(history, live);
  assert.deepEqual(merged.map((p) => p.ts), [2_000, 10_000, 11_000, 12_000, 20_000, 30_000, 31_000, 40_000]);
  assert.equal(mergeTrafficSeries(history, []), history);
  assert.equal(mergeTrafficSeries([], live), live);
});

test("scale rounds to 1/2/5 steps and only shrinks after the peak falls well below it", () => {
  assert.equal(niceCeil(1300), 2000);
  assert.equal(niceCeil(4_100_000), 5_000_000);
  assert.equal(niceCeil(0), 1);
  assert.equal(nextScale(0, null), niceCeil(MIN_SCALE_BPS));
  const big = nextScale(4_000_000, null);
  assert.equal(big, 5_000_000);
  assert.equal(nextScale(2_000_000, big), big);
  assert.ok(nextScale(300_000, big) < big);
  assert.equal(nextScale(9_000_000, big), 10_000_000);
});

test("window peak and nearest sample look only at the requested range", () => {
  const s = [pt(0, 900), pt(1000, 50), pt(2000, 70), pt(3000, 20)];
  assert.equal(windowPeak(s, 1000, "down"), 70);
  assert.equal(nearestByTs(s, 1400), 1);
  assert.equal(nearestByTs(s, 1600), 2);
  assert.equal(nearestByTs(s, 99_999), 3);
  assert.equal(nearestByTs([], 3), -1);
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
