export interface ChartPoint {
  x: number;
  y: number;
}

const sign = (v: number) => (v > 0 ? 1 : v < 0 ? -1 : 0);

/**
 * 单调三次插值（Fritsch–Carlson，同 d3 curveMonotoneX）：控制点 x 固定在各段三等分处，
 * 采样间隔不均（1s 实时流 + 2s/15s 轮询历史）也不会回卷打圈，y 不越过相邻数据点。
 */
function tangent(points: ChartPoint[], i: number): number {
  const left = points[i - 1];
  const mid = points[i];
  const right = points[i + 1];
  if (!mid) return 0;
  const h0 = left ? mid.x - left.x : 0;
  const h1 = right ? right.x - mid.x : 0;
  const s0 = left && h0 > 0 ? (mid.y - left.y) / h0 : 0;
  const s1 = right && h1 > 0 ? (right.y - mid.y) / h1 : 0;
  if (!left) return s1;
  if (!right) return s0;
  if (s0 * s1 <= 0 || h0 + h1 <= 0) return 0;
  const p = (s0 * h1 + s1 * h0) / (h0 + h1);
  return (sign(s0) + sign(s1)) * Math.min(Math.abs(s0), Math.abs(s1), 0.5 * Math.abs(p));
}

function segment(p1: ChartPoint, p2: ChartPoint, m1: number, m2: number) {
  const dx = (p2.x - p1.x) / 3;
  return { c1x: p1.x + dx, c1y: p1.y + m1 * dx, c2x: p2.x - dx, c2y: p2.y - m2 * dx };
}

export function buildSmoothPath(points: ChartPoint[]): string {
  const [first] = points;
  if (!first) return "";
  if (points.length === 1) return `M ${first.x} ${first.y}`;
  let m = tangent(points, 0);
  let d = `M ${first.x.toFixed(1)} ${first.y.toFixed(1)}`;
  for (let i = 1; i < points.length; i++) {
    const p1 = points[i - 1];
    const p2 = points[i];
    if (!p1 || !p2) continue;
    const next = tangent(points, i);
    const s = segment(p1, p2, m, next);
    m = next;
    d += ` C ${s.c1x.toFixed(1)} ${s.c1y.toFixed(1)}, ${s.c2x.toFixed(1)} ${s.c2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

/** 与 buildSmoothPath 同一条曲线在 x 处的 y；控制点在三等分处，x(t) 线性，t 可直接求得。 */
export function curveYAt(points: ChartPoint[], x: number): number | null {
  const n = points.length;
  const first = points[0];
  const last = points[n - 1];
  if (!first || !last || x < first.x || x > last.x) return null;
  if (n === 1) return first.y;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((points[mid]?.x ?? x) <= x) lo = mid;
    else hi = mid;
  }
  const p1 = points[lo];
  const p2 = points[hi];
  if (!p1 || !p2) return null;
  if (p1.y === p2.y) return p1.y;
  const s = segment(p1, p2, tangent(points, lo), tangent(points, hi));
  const span = p2.x - p1.x;
  const t = span > 0 ? (x - p1.x) / span : 0;
  const u = 1 - t;
  return u * u * u * p1.y + 3 * u * u * t * s.c1y + 3 * u * t * t * s.c2y + t * t * t * p2.y;
}
