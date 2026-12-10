import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMirrorGeometry, MIN_SCALE_BPS, nearestIndex, scaleRatio, smoothSeries } from "./trafficChart.ts";
import { placeFloating } from "./floating.ts";

test("smoothing trims single-sample spikes but keeps their position", () => {
  const out = smoothSeries([0, 0, 100, 0, 0]);
  assert.equal(out[2], 50);
  assert.ok(out[2] > out[1] && out[1] > out[0]);
  assert.deepEqual(smoothSeries([Number.NaN, -3]), [0, 0]);
});

test("sqrt scale lifts small values and clamps above max", () => {
  assert.equal(scaleRatio(25, 100), 0.5);
  assert.equal(scaleRatio(400, 100), 1);
  assert.equal(scaleRatio(5, 0), 0);
});

test("download stays above the midline and upload below it", () => {
  const samples = Array.from({ length: 12 }, (_, i) => ({ down: i * 200_000, up: i * 9_000 }));
  const g = buildMirrorGeometry(samples, 300, 120);
  assert.ok(g.down.every((p) => p.y <= g.mid && p.y >= 0));
  assert.ok(g.up.every((p) => p.y >= g.mid && p.y <= 120));
  assert.ok(g.downArea.endsWith("Z") && g.upArea.endsWith("Z"));
  assert.equal(g.xs[0], 2);
  assert.equal(g.xs[11], 298);
});

test("idle noise below the scale floor stays flat", () => {
  const g = buildMirrorGeometry([{ down: 0, up: 0 }, { down: 1024, up: 512 }, { down: 0, up: 0 }], 100, 100);
  const peak = g.mid - Math.min(...g.down.map((p) => p.y));
  assert.ok(peak < (g.mid - 4) * Math.sqrt(1024 / MIN_SCALE_BPS) + 0.01);
});

test("nearest index picks the closest sample", () => {
  assert.equal(nearestIndex([0, 10, 20], 14), 1);
  assert.equal(nearestIndex([], 3), -1);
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
