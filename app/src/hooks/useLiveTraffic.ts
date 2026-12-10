import { useMemo, useSyncExternalStore } from "react";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { appendSample, currentSession, LIVE_GAP_MS, mergeTrafficSeries, type TrafficPoint } from "../lib/trafficChart";
import type { LiveTrafficEvent, TelemetryPoint } from "../types/telemetry";

const KEEP_MS = 10 * 60_000;
const EMPTY: TrafficPoint[] = [];

let series: TrafficPoint[] = EMPTY;
let stop: (() => void) | null = null;
const listeners = new Set<() => void>();

function ingest(pt: TrafficPoint) {
  const next = appendSample(series, pt, KEEP_MS);
  if (next === series) return;
  series = next;
  listeners.forEach((fn) => fn());
}

function previewSample(ts: number): TrafficPoint {
  const p = ts / 1000;
  const burst = Math.max(0, Math.sin(p / 7)) ** 6 * 6_500_000;
  return {
    ts,
    down: Math.round(420_000 + Math.abs(Math.sin(p / 3.1)) * 1_600_000 + burst + Math.random() * 180_000),
    up: Math.round(60_000 + Math.abs(Math.cos(p / 4.3)) * 220_000 + Math.random() * 40_000),
  };
}

function start(): () => void {
  if (!isTauriRuntime()) {
    const now = Date.now();
    for (let t = now - 70_000; t <= now; t += 1000) ingest(previewSample(t));
    const id = window.setInterval(() => ingest(previewSample(Date.now())), 1000);
    return () => window.clearInterval(id);
  }
  let alive = true;
  let unlisten: (() => void) | null = null;
  const toPoint = (ev: LiveTrafficEvent): TrafficPoint => ({ ts: ev.ts, down: ev.downBps, up: ev.upBps });
  void api
    .getLiveTrafficHistory()
    .then((events) => {
      if (!alive || events.length === 0) return;
      const tip = events[events.length - 1].ts;
      series = mergeTrafficSeries(events.map(toPoint), series).filter((p) => p.ts >= tip - KEEP_MS);
      listeners.forEach((fn) => fn());
    })
    .catch(() => {});
  void subscribeEvent<LiveTrafficEvent>("cockpit://live-traffic", (ev) => ingest(toPoint(ev)))
    .then((fn) => (alive ? (unlisten = fn) : fn()))
    .catch(() => {});
  return () => {
    alive = false;
    unlisten?.();
  };
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  if (!stop) stop = start();
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0 && stop) {
      stop();
      stop = null;
    }
  };
}

const read = () => series;

/** 本机 1Hz 实时速率（模块级缓冲，后端环形缓冲回填最近 10 分钟，与 VPS 节点选择无关），只含本次连接。 */
export function useLiveTraffic(): TrafficPoint[] {
  const all = useSyncExternalStore(subscribe, read, read);
  return useMemo(() => currentSession(all), [all]);
}

/** 吞吐曲线数据源：本机走 1Hz 实时流（60s 滚动窗）；VPS 走节点轮询历史（窗口覆盖全部样本）。 */
export function useThroughput(
  history: TelemetryPoint[] | undefined,
  local: boolean
): { data: TrafficPoint[]; spanMs: number; grow: boolean; tip: TrafficPoint | null } {
  const live = useLiveTraffic();
  return useMemo(() => {
    if (local) {
      const last = live[live.length - 1];
      return { data: live, spanMs: 60_000, grow: true, tip: last && Date.now() - last.ts <= LIVE_GAP_MS ? last : null };
    }
    const data = (history ?? []).flatMap((pt) => (pt.xuiConnected === false ? [] : [{ ts: pt.ts, down: pt.vpsDownBps, up: pt.vpsUpBps }]));
    return { data, spanMs: data.length > 1 ? Math.max(60_000, data[data.length - 1].ts - data[0].ts) : 60_000, grow: false, tip: null };
  }, [history, live, local]);
}
