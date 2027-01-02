import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSmoothPath, curveYAt, pathSegments } from "./chartPath.ts";
import { buildRuns, buildSeriesGeometry, glideHeights } from "./timeSeries.ts";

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

test("marker keyframes stay on the curve between irregular samples, including partial first and last segments", () => {
  const run = [
    { x: 0, y: 100 },
    { x: 3, y: 82 },
    { x: 11, y: 0 },
    { x: 14, y: 0 },
    { x: 18, y: 90 },
    { x: 31, y: 95 },
  ];
  for (const [from, to] of [
    [0, 31],
    [1.7, 26],
    [4, 8],
    [3, 14],
    [11, 18],
  ] as const) {
    const frames = glideHeights([run], from, to, 1500);
    assert.ok(frames);
    assert.equal(frames.length, 2 + run.filter((p) => p.x > from && p.x < to).length);
    assert.equal(frames[0]?.offset, 0);
    assert.equal(frames[frames.length - 1]?.offset, 1);
    frames.forEach((b, i) => {
      if (!i) return;
      const a = frames[i - 1];
      assert.ok(a && a.offset < b.offset);
      const [c1, c2] = a.controls ?? [1 / 3, 2 / 3];
      for (let j = 0; j <= 80; j++) {
        const t = j / 80,
          u = 1 - t;
        const y: number = a.y + (b.y - a.y) * (3 * u * u * t * c1 + 3 * u * t * t * c2 + t * t * t);
        const x: number = from + (u * a.offset + t * b.offset) * (to - from);
        assert.ok(Math.abs(y - (curveYAt(run, x) ?? NaN)) < 1e-8);
      }
    });
  }
});

test("invalid or unusually dense marker intervals use the existing frame renderer", () => {
  const data = Array.from({ length: 92 }, (_, x) => ({ x, y: x % 3 }));
  assert.equal(glideHeights([data], 2, 2, 300), null);
  assert.equal(glideHeights([data], 2, 1, 300), null);
  assert.equal(glideHeights([data], 0, 91, 1500), null);
  assert.equal(glideHeights([data], 0, 90, 1500)?.length, 91);
});

test("native traffic geometry shares the exact cubic controls and disjoint runs of the SVG renderer", () => {
  const run = [
    { x: 0, y: 0 },
    { x: 9, y: 10 },
    { x: 33, y: 15 },
    { x: 46, y: 2 },
  ];
  const values = buildSmoothPath(run)
    .match(/-?\d+\.\d+/g)
    ?.map(Number);
  const paths = pathSegments([run, [{ x: 99, y: 20 }]]);
  assert.deepEqual(paths, [values, [99, 20]]);
  assert.equal(pathSegments([[{ x: 0, y: NaN }]]), null);
});
