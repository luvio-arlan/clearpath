import { buildSmoothPath, curveYAt, type ChartPoint } from "./chartPath.ts";

/** 统一时间序列几何：全站曲线（实时流量、链路 RTT、稳定性、IP 纯净分）共用，x 轴一律按真实时间。 */

/** null = 断开（不连线）；undefined = 未观测，可用虚线桥接。 */
export type SeriesValue = number | null | undefined;
export type ChartScale = "linear" | "sqrt";

interface Run {
  pts: Array<{ ts: number; v: number }>;
  /** 与上一段之间只隔着未观测样本（可桥接）。 */
  bridged: boolean;
}

interface SeriesGeometry {
  runs: ChartPoint[][];
  line: string;
  area: string;
  bridges: string;
}

const finite = (v: SeriesValue): v is number => typeof v === "number" && Number.isFinite(v);

export const COARSE_STEPS = [1, 2, 5, 10] as const;
/** 带坐标轴的图用细档位：245ms 峰值落在 300 而不是 500，纵向不浪费一半高度。 */
export const FINE_STEPS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10] as const;

/** 按档位 × 10ⁿ 向上取整（默认 1 / 2 / 5）。 */
export function niceCeil(v: number, steps: readonly number[] = COARSE_STEPS): number {
  if (!(v > 0)) return 1;
  const exp = 10 ** Math.floor(Math.log10(v));
  const f = v / exp;
  return (steps.find((s) => f <= s + 1e-9) ?? 10) * exp;
}

/** 刻度滞回：峰值超出即放大，跌到当前刻度 30% 以下才收缩，避免曲线随尖峰进出反复缩放。 */
export function nextScale(peak: number, prev: number | null, floor = 1, steps: readonly number[] = COARSE_STEPS): number {
  const p = finite(peak) && peak > 0 ? peak * 1.1 : 0;
  const want = niceCeil(Math.max(floor, p), steps);
  if (prev != null && want < prev && p > prev * 0.3) return prev;
  return want;
}

/** 值 → [0,1] 高度比；sqrt 让小流量也看得见、单次尖峰不压扁其余数据。 */
export function scaleRatio(value: number, max: number, scale: ChartScale = "sqrt"): number {
  if (!(max > 0) || !finite(value) || value <= 0) return 0;
  const r = Math.min(value, max) / max;
  return scale === "sqrt" ? Math.sqrt(r) : r;
}

/** scaleRatio 的反函数，用于坐标轴标签。 */
export function axisValue(ratio: number, max: number, scale: ChartScale): number {
  return (scale === "sqrt" ? ratio * ratio : ratio) * max;
}

/** 第 i 个样本的时间戳（负数从尾部数）；越界返回 NaN，比较恒为 false。 */
export function tsAt<T extends { ts: number }>(rows: readonly T[], i: number): number {
  return rows[i < 0 ? rows.length + i : i]?.ts ?? Number.NaN;
}

/** 按时间戳二分查找最近样本。 */
export function nearestByTs<T extends { ts: number }>(rows: T[], ts: number): number {
  const n = rows.length;
  if (n === 0) return -1;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (tsAt(rows, m) <= ts) lo = m;
    else hi = m;
  }
  return Math.abs(tsAt(rows, hi) - ts) < Math.abs(tsAt(rows, lo) - ts) ? hi : lo;
}

/** 精确按时间戳查找样本下标；不存在或输入无效返回 -1。悬停检查按时间戳锚定，不使用会随裁剪漂移的数组下标。 */
function findByTs<T extends { ts: number }>(rows: readonly T[], ts: number): number {
  if (!Number.isFinite(ts) || rows.length === 0) return -1;
  let lo = 0;
  let hi = rows.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cur = rows[mid]?.ts ?? Number.NaN;
    if (cur === ts) return mid;
    if (cur < ts) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** 按时间戳解析当前检查的样本；样本已被裁剪、数据源切换或数据清空后返回 null，调用方应结束检查并恢复实时。 */
export function resolveAnchor<T extends { ts: number }>(rows: readonly T[], anchorTs: number | null | undefined): { index: number; row: T } | null {
  if (anchorTs == null) return null;
  const index = findByTs(rows, anchorTs);
  const row = index >= 0 ? rows[index] : undefined;
  return row ? { index, row } : null;
}

/**
 * 数据更新后复核检查锚点：样本滑出窗口、时间回退（换源/时钟回拨）或样本不足时返回 null；
 * 否则返回原时间戳，让检查继续对准同一个样本而不是漂移到相邻下标。
 */
export function reconcileAnchor<T extends { ts: number }>(rows: readonly T[], anchorTs: number | null | undefined, previousLatestTs: number): number | null {
  if (anchorTs == null || rows.length < 2) return null;
  const latest = rows[rows.length - 1]?.ts ?? Number.NaN;
  if (Number.isFinite(previousLatestTs) && Number.isFinite(latest) && latest < previousLatestTs) return null;
  return findByTs(rows, anchorTs) >= 0 ? anchorTs : null;
}

/** 时间范围 [fromTs, toTs] 内的首尾样本下标（含端点）；范围内没有样本或参数无效返回 null。 */
export function visibleSpan<T extends { ts: number }>(rows: readonly T[], fromTs: number, toTs: number): [number, number] | null {
  if (rows.length === 0 || !Number.isFinite(fromTs) || !Number.isFinite(toTs) || toTs < fromTs) return null;
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((rows[mid]?.ts ?? Number.NaN) < fromTs) lo = mid + 1;
    else hi = mid;
  }
  const first = lo;
  if (first >= rows.length || (rows[first]?.ts ?? Number.NaN) > toTs) return null;
  lo = first;
  hi = rows.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((rows[mid]?.ts ?? Number.NaN) <= toTs) lo = mid;
    else hi = mid - 1;
  }
  return [first, lo];
}

/** 键盘逐样本检查：方向键在可见范围内步进并夹在首尾；当前不在范围内（首次进入或被裁剪）时落到最新样本。 */
export function stepInspectIndex(current: number, dir: -1 | 1, span: readonly [number, number]): number {
  const [lo, hi] = span;
  if (hi < lo) return -1;
  if (current < lo || current > hi) return hi;
  return Math.min(hi, Math.max(lo, current + dir));
}

export function windowPeak<T extends { ts: number }>(rows: T[], fromTs: number, value: (r: T) => SeriesValue): number {
  let peak = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (!row || row.ts < fromTs) break;
    const v = value(row);
    if (finite(v) && v > peak) peak = v;
  }
  return peak;
}

/** 从最新样本回查到可视区域左侧。任一序列变化、缺数、断流或未铺满都不能停止滚动。 */
export function flatWindow<T extends { ts: number }>(
  rows: readonly T[],
  series: readonly { value: (row: T) => SeriesValue }[],
  from: number,
  gap: number,
): boolean {
  const last = rows[rows.length - 1];
  if (!last || !series.length || !(last.ts > from) || !(gap > 0)) return false;
  const values = series.map((s) => s.value(last));
  if (!values.every(finite)) return false;
  let next = last.ts;
  for (let i = rows.length - 2; i >= 0; i--) {
    const row = rows[i];
    if (!row || !(next > row.ts) || next - row.ts > gap) return false;
    if (series.some((s, j) => s.value(row) !== values[j])) return false;
    if (row.ts <= from) return true;
    next = row.ts;
  }
  return false;
}

/** 最近若干样本间隔的中位数（毫秒），用于自适应渲染滞后与断流判定。 */
export function medianInterval<T extends { ts: number }>(rows: T[], take = 9): number {
  const gaps: number[] = [];
  for (let i = rows.length - 1; i > 0 && gaps.length < take; i--) {
    const d = tsAt(rows, i) - tsAt(rows, i - 1);
    if (d > 0) gaps.push(d);
  }
  gaps.sort((a, b) => a - b);
  return gaps[gaps.length >> 1] ?? 1000;
}

/** 渲染滞后上限：防止首样本大断档把滞后拉到几十秒。 */
export function clampLag(medMs: number): number {
  const m = Number.isFinite(medMs) && medMs > 0 ? Math.min(5_000, Math.max(500, medMs)) : 1_000;
  return Math.min(m * 2, m + 4_000);
}

/** 平滑渲染滞后：样本间隔轻微波动时不瞬间拉大 lag，避免目标时间倒退触发回跳卡顿。 */
export function smoothLag(cur: number, target: number, dt: number, tau = 2_000): number {
  if (!Number.isFinite(cur) || cur <= 0 || dt <= 0) return target;
  const next = cur + (target - cur) * (1 - Math.exp(-dt / tau));
  return Math.abs(target - next) < 1 ? target : next;
}

/** 目标时间防微抖：lag 或时钟小幅波动时不倒退触发回跳，大跨度切源/回拨仍交由 shouldSnapEnd 对齐。 */
export function stabilizeTarget(cur: number, raw: number, lag: number, live?: number, reduce = false): number {
  if (!live || reduce || !Number.isFinite(cur)) return raw;
  return raw < cur && cur - raw < Math.max(300, lag * 0.25) ? cur : raw;
}

/** 隐藏恢复或大跨度跳变时直接对齐目标时间，避免 180ms 缓动高速甩屏。 */
export function shouldSnapEnd(cur: number, target: number, lag: number, live?: number, reduce = false): boolean {
  if (!Number.isFinite(cur) || reduce || !live) return true;
  if (target < cur) return true;
  return target - cur > Math.max(3_000, lag * 1.5);
}

const MAX_GLIDE_MS = 1_500;

/** 匀速段不能越过最新样本或从生长切换到平移的边界。 */
export function glideDuration(end: number, latest: number, first: number, span: number): number {
  if (end < first || !(latest > end)) return 0;
  const boundary = first + span;
  return Math.min(MAX_GLIDE_MS, latest - end, end < boundary ? boundary - end : Infinity);
}

/** 标记按曲线每秒取 60 个关键帧，最多预备 1.5 秒。遇到缺口时返回 null，交回逐帧绘制。 */
export function glideHeights(runs: ChartPoint[][], from: number, to: number, duration: number): number[] | null {
  const run = runs.find((r) => (r[0]?.x ?? Infinity) <= from && (r[r.length - 1]?.x ?? -Infinity) >= to);
  if (!run || !(to > from) || !(duration > 0 && duration <= MAX_GLIDE_MS)) return null;
  const steps = Math.ceil(duration / (1000 / 60));
  const heights = [];
  for (let i = 0; i <= steps; i++) {
    const y = curveYAt(run, i === steps ? to : from + ((to - from) * i) / steps);
    if (y == null) return null;
    heights.push(y);
  }
  return heights;
}

/** 切段：null 或时间间隔超过 gapMs 处断开；中间只有 undefined（未观测）时标记为可桥接。 */
export function buildRuns<T extends { ts: number }>(rows: T[], value: (r: T) => SeriesValue, gapMs: number): Run[] {
  const runs: Run[] = [];
  let cur: Run | null = null;
  let bridge = false;
  for (const r of rows) {
    if (!Number.isFinite(r.ts)) continue;
    const v = value(r);
    if (!finite(v)) {
      if (cur) runs.push(cur);
      bridge = v === undefined && (cur != null || bridge);
      cur = null;
      continue;
    }
    const last = cur?.pts[cur.pts.length - 1];
    if (cur && last && r.ts - last.ts > gapMs) {
      runs.push(cur);
      cur = null;
      bridge = false;
    }
    if (!cur) {
      cur = { pts: [], bridged: bridge && runs.length > 0 };
      bridge = false;
    }
    cur.pts.push({ ts: r.ts, v });
  }
  if (cur) runs.push(cur);
  return runs;
}

const fmt = (n: number) => n.toFixed(1);

/** 水平段两端的切线都为零。只省掉中间的绘图点，原始的悬停样本和断流边界不动。 */
function plotPoints(run: Run, toX: (ts: number) => number, toY: (v: number) => number) {
  const points: ChartPoint[] = [];
  for (const p of run.pts) {
    const x = toX(p.ts);
    const y = toY(p.v);
    const n = points.length;
    const tail = points[n - 1];
    if (tail && tail.y === y && points[n - 2]?.y === y && x > tail.x) tail.x = x;
    else points.push({ x, y });
  }
  return points;
}

/** 每段单调三次曲线；单点段画成零长度圆头线（可见的点）；area 闭合到 baseY。 */
export function buildSeriesGeometry(runs: Run[], toX: (ts: number) => number, toY: (v: number) => number, baseY: number, fill = true): SeriesGeometry {
  const pts = runs.map((run) => plotPoints(run, toX, toY));
  let line = "";
  let area = "";
  let bridges = "";
  pts.forEach((seg, i) => {
    const head = seg[0];
    const tail = seg[seg.length - 1];
    if (!head || !tail) return;
    if (seg.length === 1) {
      line += ` M ${fmt(head.x)} ${fmt(head.y)} h 0.01`;
    } else {
      const d = buildSmoothPath(seg);
      line += ` ${d}`;
      if (fill) area += ` ${d} L ${fmt(tail.x)} ${fmt(baseY)} L ${fmt(head.x)} ${fmt(baseY)} Z`;
    }
    const prev = pts[i - 1];
    const p = prev?.[prev.length - 1];
    if (runs[i]?.bridged && p) {
      bridges += ` M ${fmt(p.x)} ${fmt(p.y)} L ${fmt(head.x)} ${fmt(head.y)}`;
    }
  });
  return { runs: pts, line: line.trim(), area: area.trim(), bridges: bridges.trim() };
}

export interface PairPoint {
  ts: number;
  a: number | null;
  b: number | null;
}

/** 按时间分箱求均值：24h 的 1 分钟桶有 1440 个，逐点画会满屏毛刺；箱内全空则保持断开。 */
export function binPairs(rows: PairPoint[], binMs: number): PairPoint[] {
  const out: PairPoint[] = [];
  let key = Number.NaN;
  let acc = { ts: 0, n: 0, a: 0, an: 0, b: 0, bn: 0 };
  const flush = () => {
    if (acc.n === 0) return;
    out.push({ ts: Math.round(acc.ts / acc.n), a: acc.an ? acc.a / acc.an : null, b: acc.bn ? acc.b / acc.bn : null });
  };
  for (const r of rows) {
    const k = Math.floor(r.ts / binMs);
    if (k !== key) {
      flush();
      key = k;
      acc = { ts: 0, n: 0, a: 0, an: 0, b: 0, bn: 0 };
    }
    acc.ts += r.ts;
    acc.n++;
    if (finite(r.a)) {
      acc.a += r.a;
      acc.an++;
    }
    if (finite(r.b)) {
      acc.b += r.b;
      acc.bn++;
    }
  }
  flush();
  return out;
}
