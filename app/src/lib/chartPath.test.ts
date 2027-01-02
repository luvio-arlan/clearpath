import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSmoothPath, curveYAt } from "./chartPath.ts";
import { buildRuns, buildSeriesGeometry } from "./timeSeries.ts";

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

test("uneven sample spacing never loops back or overshoots neighbours", () => {
  const xs = [0, 150, 151, 152, 153, 300, 301, 302];
  const vals = [40, 90, 10, 95, 0, 60, 5, 70];
  const pts = xs.map((x, i) => ({ x, y: vals[i] ?? NaN }));
  const nums = [...buildSmoothPath(pts).matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
  for (const [i, p] of nums.entries()) assert.ok(i === 0 || p.x >= (nums[i - 1]?.x ?? NaN) - 0.05, `x goes backwards at ${i}`);
  assert.ok(nums.every(({ y }) => y >= 0 && y <= 95));
  for (let x = 0; x <= 302; x += 0.5) {
    const y = curveYAt(pts, x) ?? NaN;
    const i = xs.findIndex((v, k) => x >= v && x <= (xs[k + 1] ?? NaN));
    const a = vals[i] ?? NaN;
    const b = vals[i + 1] ?? a;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    assert.ok(y >= lo - 1e-9 && y <= hi + 1e-9, `y ${y} escapes [${lo}, ${hi}] at x=${x}`);
  }
});

test("horizontal geometry keeps both bends, gap edges and every inspection sample", () => {
  const rows = [2, 8, 10, 10, 10, 10, 7, 2, 2, 2, null, 6, 6, 6].map((v, ts) => ({ ts: ts * (ts + 1), v }));
  const runs = buildRuns(rows, (r) => r.v, 100);
  const geometry = buildSeriesGeometry(
    runs,
    (x) => x,
    (y) => y,
    0,
  );
  assert.deepEqual(
    geometry.runs.map((run) => run.map((p) => p.x)),
    [
      [0, 2, 6, 30, 42, 56, 90],
      [132, 182],
    ],
  );
  assert.equal(runs[0]?.pts.length, 10);
  for (const [i, run] of runs.entries()) {
    const raw = run.pts.map((p) => ({ x: p.ts, y: p.v }));
    const compressed = geometry.runs[i] ?? [];
    for (let x = 0; x < 190; x += 0.5) {
      const actual = curveYAt(compressed, x);
      const expected = curveYAt(raw, x);
      if (expected == null) assert.equal(actual, null);
      else assert.ok(actual != null && Math.abs(actual - expected) < 1e-9);
    }
  }
});
