import { buildSmoothPath, type ChartPoint } from "./chartPath.ts";

export interface TrafficPoint {
  ts: number;
  down: number;
  up: number;
}

export interface TrafficLayout {
  mid: number;
  downH: number;
  upH: number;
}

export interface TrafficPaths {
  down: ChartPoint[];
  up: ChartPoint[];
  downLine: string;
  upLine: string;
  downArea: string;
  upArea: string;
}

/** 空闲噪声的刻度下限：几 KB/s 的心跳不该画成满幅山峰。 */
export const MIN_SCALE_BPS = 48 * 1024;
/** 实时流相邻样本超过该间隔视为断流，由轮询历史补齐。 */
export const LIVE_GAP_MS = 3_500;
const CLOCK_RESET_MS = 10_000;

const clean = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);

/** 追加实时样本：乱序丢弃、系统时钟大幅回拨时重置，并裁掉 keepMs 之前的旧样本。 */
export function appendSample(series: TrafficPoint[], pt: TrafficPoint, keepMs: number): TrafficPoint[] {
  if (!Number.isFinite(pt.ts)) return series;
  const next = { ts: pt.ts, down: clean(pt.down), up: clean(pt.up) };
  const last = series[series.length - 1];
  if (last && pt.ts <= last.ts) return last.ts - pt.ts > CLOCK_RESET_MS ? [next] : series;
  let start = 0;
  while (start < series.length && series[start].ts < pt.ts - keepMs) start++;
  const out = series.slice(start);
  out.push(next);
  return out;
}

/** 1Hz 实时流为主；实时流未覆盖的时段（窗口隐藏、断流）用轮询历史补齐。 */
export function mergeTrafficSeries(history: TrafficPoint[], live: TrafficPoint[], gapMs = LIVE_GAP_MS): TrafficPoint[] {
  if (live.length === 0) return history;
  const runs: Array<[number, number]> = [];
  for (const p of live) {
    const run = runs[runs.length - 1];
    if (run && p.ts - run[1] <= gapMs) run[1] = p.ts;
    else runs.push([p.ts, p.ts]);
  }
  const margin = gapMs / 2;
  const extra = history.filter((p) => Number.isFinite(p.ts) && !runs.some(([a, b]) => p.ts >= a - margin && p.ts <= b + margin));
  if (extra.length === 0) return live;
  return [...extra, ...live].sort((a, b) => a.ts - b.ts);
}

/** 1 / 2 / 5 × 10ⁿ 向上取整。 */
export function niceCeil(v: number): number {
  if (!(v > 0)) return 1;
  const exp = 10 ** Math.floor(Math.log10(v));
  const f = v / exp;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * exp;
}

/** 刻度滞回：峰值超出即放大，跌到当前刻度 30% 以下才收缩，避免曲线随尖峰进出反复缩放。 */
export function nextScale(peak: number, prev: number | null): number {
  const want = niceCeil(Math.max(MIN_SCALE_BPS, clean(peak) * 1.1));
  if (prev != null && want < prev && clean(peak) * 1.1 > prev * 0.3) return prev;
  return want;
}

export function windowPeak(series: TrafficPoint[], fromTs: number, key: "down" | "up"): number {
  let peak = 0;
  for (let i = series.length - 1; i >= 0 && series[i].ts >= fromTs; i--) peak = Math.max(peak, clean(series[i][key]));
  return peak;
}

/** 平方根刻度：小流量也看得见，单次尖峰不再把其余数据压成一条线。 */
export function scaleRatio(value: number, max: number): number {
  if (max <= 0) return 0;
  return Math.sqrt(Math.min(clean(value), max) / max);
}

/** 下行在中线以上、上行在中线以下。 */
export function trafficLayout(height: number, split = 0.64, padY = 4): TrafficLayout {
  const mid = Math.round(padY + (height - padY * 2) * split);
  return { mid, downH: mid - padY, upH: height - padY - mid };
}

export function buildTrafficPaths(
  series: TrafficPoint[],
  toX: (ts: number) => number,
  layout: TrafficLayout,
  downMax: number,
  upMax: number
): TrafficPaths {
  const { mid, downH, upH } = layout;
  const down = series.map((s) => ({ x: toX(s.ts), y: mid - scaleRatio(s.down, downMax) * downH }));
  const up = series.map((s) => ({ x: toX(s.ts), y: mid + scaleRatio(s.up, upMax) * upH }));
  const close = (line: string, pts: ChartPoint[]) =>
    pts.length > 1 ? `${line} L ${pts[pts.length - 1].x.toFixed(1)} ${mid} L ${pts[0].x.toFixed(1)} ${mid} Z` : "";
  const downLine = buildSmoothPath(down);
  const upLine = buildSmoothPath(up);
  return { down, up, downLine, upLine, downArea: close(downLine, down), upArea: close(upLine, up) };
}

/** 按时间戳二分查找最近样本。 */
export function nearestByTs(series: TrafficPoint[], ts: number): number {
  const n = series.length;
  if (n === 0) return -1;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (series[m].ts <= ts) lo = m;
    else hi = m;
  }
  return Math.abs(series[hi].ts - ts) < Math.abs(series[lo].ts - ts) ? hi : lo;
}
