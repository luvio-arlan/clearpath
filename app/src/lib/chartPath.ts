export interface ChartPoint {
  x: number;
  y: number;
}

const clamp = (v: number, a: number, b: number) => Math.min(Math.max(v, Math.min(a, b)), Math.max(a, b));

/** 单调 Catmull-Rom → 三次贝塞尔：控制点 y 夹在两端之间，曲线不会越过数据。 */
function segmentControls(points: ChartPoint[], i: number) {
  const p0 = points[Math.max(0, i - 1)];
  const p1 = points[i];
  const p2 = points[i + 1];
  const p3 = points[Math.min(points.length - 1, i + 2)];
  return {
    p1,
    p2,
    c1x: p1.x + (p2.x - p0.x) / 6,
    c1y: clamp(p1.y + (p2.y - p0.y) / 6, p1.y, p2.y),
    c2x: p2.x - (p3.x - p1.x) / 6,
    c2y: clamp(p2.y - (p3.y - p1.y) / 6, p1.y, p2.y),
  };
}

export function buildSmoothPath(points: ChartPoint[]): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const s = segmentControls(points, i);
    d += ` C ${s.c1x.toFixed(1)} ${s.c1y.toFixed(1)}, ${s.c2x.toFixed(1)} ${s.c2y.toFixed(1)}, ${s.p2.x.toFixed(1)} ${s.p2.y.toFixed(1)}`;
  }
  return d;
}

/** 与 buildSmoothPath 同一条曲线在 x 处的 y（x 递增序列，二分定位分段）。 */
export function curveYAt(points: ChartPoint[], x: number): number | null {
  const n = points.length;
  if (n === 0 || x < points[0].x || x > points[n - 1].x) return null;
  if (n === 1) return points[0].y;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (points[m].x <= x) lo = m;
    else hi = m;
  }
  const s = segmentControls(points, lo);
  const span = s.p2.x - s.p1.x;
  const t = span > 0 ? (x - s.p1.x) / span : 0;
  const u = 1 - t;
  return u * u * u * s.p1.y + 3 * u * u * t * s.c1y + 3 * u * t * t * s.c2y + t * t * t * s.p2.y;
}
