import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSmoothPath, curveYAt } from "./chartPath.ts";

function ys(path: string): number[] {
  return [...path.matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[2]));
}

test("smooth path never dips below the baseline or above a spike", () => {
  const baseline = 100;
  const pts = [0, 0, 0, 95, 0, 0, 3, 0].map((h, i) => ({ x: i * 10, y: baseline - h }));
  const all = ys(buildSmoothPath(pts));
  assert.ok(all.length > pts.length);
  assert.ok(Math.max(...all) <= baseline, `overshoots below baseline: ${Math.max(...all)}`);
  assert.ok(Math.min(...all) >= baseline - 95, `overshoots above spike: ${Math.min(...all)}`);
});

test("smooth path handles empty and single-point input", () => {
  assert.equal(buildSmoothPath([]), "");
  assert.equal(buildSmoothPath([{ x: 1, y: 2 }]), "M 1 2");
});

test("curveYAt follows the drawn curve and stays within segment bounds", () => {
  const pts = [0, 40, 10, 80, 20].map((y, i) => ({ x: i * 10, y }));
  for (const p of pts) assert.ok(Math.abs((curveYAt(pts, p.x) ?? NaN) - p.y) < 1e-9);
  const mid = curveYAt(pts, 15) ?? NaN;
  assert.ok(mid >= 10 && mid <= 80);
  assert.equal(curveYAt(pts, -1), null);
  assert.equal(curveYAt(pts, 41), null);
  assert.equal(curveYAt([], 0), null);
});
