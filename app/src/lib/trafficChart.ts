import { buildSmoothPath, type ChartPoint } from "./chartPath.ts";

export interface TrafficSample {
  down: number;
  up: number;
}

export interface MirrorGeometry {
  mid: number;
  xs: number[];
  down: ChartPoint[];
  up: ChartPoint[];
  downLine: string;
  upLine: string;
  downArea: string;
  upArea: string;
}

/** 空闲噪声的刻度下限：几 KB/s 的心跳不该画成满幅山峰。 */
export const MIN_SCALE_BPS = 48 * 1024;

const clean = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);

/** [1,2,1] 加权平滑：削掉采样毛刺，保留形状与峰位。 */
export function smoothSeries(values: number[]): number[] {
  if (values.length < 3) return values.map(clean);
  return values.map((_, i) => {
    const a = clean(values[Math.max(0, i - 1)]);
    const b = clean(values[i]);
    const c = clean(values[Math.min(values.length - 1, i + 1)]);
    return (a + 2 * b + c) / 4;
  });
}

/** 平方根刻度：小流量也看得见，单次尖峰不再把其余数据压成一条线。 */
export function scaleRatio(value: number, max: number): number {
  if (max <= 0) return 0;
  return Math.sqrt(Math.min(clean(value), max) / max);
}

/** 下行画在中线以上、上行画在中线以下，各自独立刻度。 */
export function buildMirrorGeometry(
  samples: TrafficSample[],
  width: number,
  height: number,
  split = 0.66,
  padX = 2,
  padY = 4
): MirrorGeometry {
  const mid = Math.round(padY + (height - padY * 2) * split);
  const downH = mid - padY;
  const upH = height - padY - mid;
  const downs = smoothSeries(samples.map((s) => s.down));
  const ups = smoothSeries(samples.map((s) => s.up));
  const downMax = Math.max(MIN_SCALE_BPS, ...downs) * 1.08;
  const upMax = Math.max(MIN_SCALE_BPS, ...ups) * 1.08;
  const step = samples.length > 1 ? (width - padX * 2) / (samples.length - 1) : 0;
  const xs = samples.map((_, i) => padX + i * step);
  const down = xs.map((x, i) => ({ x, y: mid - scaleRatio(downs[i], downMax) * downH }));
  const up = xs.map((x, i) => ({ x, y: mid + scaleRatio(ups[i], upMax) * upH }));
  const close = (line: string, pts: ChartPoint[]) =>
    pts.length > 1 ? `${line} L ${pts[pts.length - 1].x.toFixed(1)} ${mid} L ${pts[0].x.toFixed(1)} ${mid} Z` : "";
  const downLine = buildSmoothPath(down);
  const upLine = buildSmoothPath(up);
  return { mid, xs, down, up, downLine, upLine, downArea: close(downLine, down), upArea: close(upLine, up) };
}

export function nearestIndex(xs: number[], x: number): number {
  if (xs.length === 0) return -1;
  let best = 0;
  for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - x) < Math.abs(xs[best] - x)) best = i;
  return best;
}
