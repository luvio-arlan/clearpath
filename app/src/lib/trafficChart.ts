import type { TelemetryPoint, TelemetrySnapshot } from "../types/telemetry.ts";

export interface TrafficPoint {
  ts: number;
  down: number;
  up: number;
}

export type ChartTrafficPoint = TrafficPoint | { ts: number; down: null; up: null };

/** 保留未连通采样的时间戳，避免曲线把短暂断流连接成连续流量。旧历史没有连接标志，沿用原读数。 */
export function vpsTraffic(history: ReadonlyArray<Pick<TelemetryPoint, "ts" | "xuiConnected" | "vpsDownBps" | "vpsUpBps">>): ChartTrafficPoint[] {
  if (!history.some((p) => p.xuiConnected !== false)) return [];
  return history.map((p) => (p.xuiConnected === false ? { ts: p.ts, down: null, up: null } : { ts: p.ts, down: p.vpsDownBps, up: p.vpsUpBps }));
}

/** 空闲噪声的刻度下限：几 KB/s 的心跳不该画成满幅山峰。 */
export const MIN_SCALE_BPS = 48 * 1024;
/** 实时流相邻样本超过该间隔视为断流，由轮询历史补齐。 */
export const LIVE_GAP_MS = 3_500;
const CLOCK_RESET_MS = 10_000;

export function isFreshSample(ts: number, now: number) {
  return now >= ts && now - ts <= LIVE_GAP_MS;
}

export function localRate(live: TrafficPoint | undefined, snapshot: TelemetrySnapshot | null, now: number): TrafficPoint | null {
  if (live && isFreshSample(live.ts, now)) return live;
  if (!snapshot?.localShield.mihomoConnected || !isFreshSample(snapshot.timestamp, now)) return null;
  const { localDownBps: down, localUpBps: up } = snapshot.localShield;
  if (![down, up].every((value) => Number.isFinite(value) && value >= 0)) return null;
  return { ts: snapshot.timestamp, down, up };
}

/** 断流超过该时长视为内核重启后的新一次连接：实时图只画本次连接，从左侧重新生长。 */
export const SESSION_GAP_MS = 15_000;

const clean = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);

/** 追加实时样本：乱序丢弃、系统时钟大幅回拨时重置，并裁掉 keepMs 之前的旧样本。 */
export function appendSample(series: TrafficPoint[], pt: TrafficPoint, keepMs: number): TrafficPoint[] {
  if (!Number.isFinite(pt.ts)) return series;
  const next = { ts: pt.ts, down: clean(pt.down), up: clean(pt.up) };
  const last = series[series.length - 1];
  if (last && pt.ts <= last.ts) return last.ts - pt.ts > CLOCK_RESET_MS ? [next] : series;
  const start = series.findIndex((p) => p.ts >= pt.ts - keepMs);
  return [...(start < 0 ? [] : series.slice(start)), next];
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

/** 只保留最近一次连接的样本（后端环形缓冲可能还留着上次连接的数据）。 */
export function currentSession(series: TrafficPoint[], gapMs = SESSION_GAP_MS): TrafficPoint[] {
  let i = series.length - 1;
  while (i > 0 && (series[i]?.ts ?? 0) - (series[i - 1]?.ts ?? 0) <= gapMs) i--;
  return i <= 0 ? series : series.slice(i);
}
