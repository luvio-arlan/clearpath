export interface ChartPoint {
  x: number;
  y: number;
}

const sign = (v: number) => (v > 0 ? 1 : v < 0 ? -1 : 0);

/**
 * 单调三次插值（Fritsch–Carlson，同 d3 curveMonotoneX）：控制点 x 固定在各段三等分处，
 * 采样间隔不均（1s 实时流 + 2s/15s 轮询历史）也不会回卷打圈，y 不越过相邻数据点。
 */
function tangents(points: ChartPoint[]): number[] {
  const n = points.length;
  const h: number[] = [];
  const s: number[] = [];
  points.forEach((b, i) => {
    const a = points[i - 1];
    if (!a) return;
    const dx = b.x - a.x;
    h.push(dx);
    s.push(dx > 0 ? (b.y - a.y) / dx : 0);
  });
  const m = new Array<number>(n).fill(0);
  if (n < 2) return m;
  m[0] = s[0] ?? 0;
  m[n - 1] = s[n - 2] ?? 0;
  for (let i = 1; i < n - 1; i++) {
    const h0 = h[i - 1] ?? 0;
    const h1 = h[i] ?? 0;
    const s0 = s[i - 1] ?? 0;
    const s1 = s[i] ?? 0;
    if (s0 * s1 <= 0 || h0 + h1 <= 0) continue;
    const p = (s0 * h1 + s1 * h0) / (h0 + h1);
    m[i] = (sign(s0) + sign(s1)) * Math.min(Math.abs(s0), Math.abs(s1), 0.5 * Math.abs(p));
  }
  return m;
}

function segment(p1: ChartPoint, p2: ChartPoint, m1: number, m2: number) {
  const dx = (p2.x - p1.x) / 3;
  return { c1x: p1.x + dx, c1y: p1.y + m1 * dx, c2x: p2.x - dx, c2y: p2.y - m2 * dx };
}

export function buildSmoothPath(points: ChartPoint[]): string {
  const [first] = points;
  if (!first) return "";
  if (points.length === 1) return `M ${first.x} ${first.y}`;
  const m = tangents(points);
  let d = `M ${first.x.toFixed(1)} ${first.y.toFixed(1)}`;
  for (let i = 1; i < points.length; i++) {
    const p1 = points[i - 1];
    const p2 = points[i];
    if (!p1 || !p2) continue;
    const s = segment(p1, p2, m[i - 1] ?? 0, m[i] ?? 0);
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
  const from = Math.max(0, lo - 1);
  const local = points.slice(from, Math.min(n, lo + 3));
  const m = tangents(local);
  const k = lo - from;
  const p1 = local[k];
  const p2 = local[k + 1];
  if (!p1 || !p2) return null;
  const s = segment(p1, p2, m[k] ?? 0, m[k + 1] ?? 0);
  const span = p2.x - p1.x;
  const t = span > 0 ? (x - p1.x) / span : 0;
  const u = 1 - t;
  return u * u * u * p1.y + 3 * u * u * t * s.c1y + 3 * u * t * t * s.c2y + t * t * t * p2.y;
}
