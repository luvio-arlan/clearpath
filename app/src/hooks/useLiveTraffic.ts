import { useMemo, useSyncExternalStore } from "react";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { appendSample, currentSession, isFreshSample, LIVE_GAP_MS, mergeTrafficSeries, type TrafficPoint } from "../lib/trafficChart";
import type { LiveTrafficEvent, TelemetryPoint } from "../types/telemetry";
import { reportError } from "../lib/report";

const KEEP_MS = 10 * 60_000;
const BACKFILL_COOLDOWN_MS = 500;
const MAX_PENDING = KEEP_MS / 1000;
const EMPTY: TrafficPoint[] = [];

let series: TrafficPoint[] = EMPTY;
let stop: (() => void) | null = null;
let backfilling = false;
let lastBackfillAt = 0;
let pendingPts: TrafficPoint[] = [];
const listeners = new Set<() => void>();

const notify = () => {
  for (const fn of listeners) fn();
};
const toPoint = (ev: LiveTrafficEvent): TrafficPoint => ({ ts: ev.ts, down: ev.downBps, up: ev.upBps });

function appendNow(pt: TrafficPoint) {
  const next = appendSample(series, pt, KEEP_MS);
  if (next === series) return;
  series = next;
  notify();
}

function backfill(force = false) {
  if (!isTauriRuntime() || backfilling) return;
  const now = Date.now();
  if (!force && now - lastBackfillAt < BACKFILL_COOLDOWN_MS) return;
  backfilling = true;
  lastBackfillAt = now;
  void api
    .getLiveTrafficHistory()
    .then((events) => {
      let merged = events.length > 0 ? mergeTrafficSeries(events.map(toPoint), series) : series;
      for (const pt of pendingPts) merged = appendSample(merged, pt, KEEP_MS);
      pendingPts = [];
      if (merged.length > 0) {
        const tip = merged[merged.length - 1].ts;
        merged = merged.filter((p) => p.ts >= tip - KEEP_MS);
      }
      backfilling = false;
      if (merged !== series) {
        series = merged;
        notify();
      }
    })
    .catch(() => {
      const queued = pendingPts;
      pendingPts = [];
      backfilling = false;
      for (const pt of queued) appendNow(pt);
    });
}

function ingest(pt: TrafficPoint) {
  if (isTauriRuntime()) {
    if (backfilling) {
      if (pendingPts.length === MAX_PENDING) pendingPts.shift();
      pendingPts.push(pt);
      return;
    }
    const last = series[series.length - 1];
    if (last && pt.ts - last.ts > LIVE_GAP_MS) {
      pendingPts.push(pt);
      backfill(true);
      return;
    }
  }
  appendNow(pt);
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
    for (let t = now - 70_000; t <= now; t += 1000) appendNow(previewSample(t));
    const id = window.setInterval(() => appendNow(previewSample(Date.now())), 1000);
    return () => window.clearInterval(id);
  }
  let alive = true;
  let unlistenTraffic: (() => void) | null = null;
  let unlistenPopover: (() => void) | null = null;
  backfill(true);
  void subscribeEvent<LiveTrafficEvent>("cockpit://live-traffic", (ev) => {
    if (alive) ingest(toPoint(ev));
  })
    .then((fn) => {
      if (alive) unlistenTraffic = fn;
      else fn();
    })
    .catch(reportError("traffic.subscribe"));
  void subscribeEvent<{ open?: boolean } | boolean>("cockpit://popover-visibility", (payload) => {
    if (!alive) return;
    const open = typeof payload === "boolean" ? payload : Boolean(payload?.open);
    if (open) backfill(true);
  })
    .then((fn) => {
      if (alive) unlistenPopover = fn;
      else fn();
    })
    .catch(reportError("traffic.history"));
  const syncIfStale = () => {
    if (!alive || document.hidden) return;
    const last = series[series.length - 1];
    if (!last || !isFreshSample(last.ts, Date.now())) backfill();
  };
  document.addEventListener("visibilitychange", syncIfStale);
  window.addEventListener("focus", syncIfStale);
  return () => {
    alive = false;
    unlistenTraffic?.();
    unlistenPopover?.();
    document.removeEventListener("visibilitychange", syncIfStale);
    window.removeEventListener("focus", syncIfStale);
  };
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  if (!stop) stop = start();
  else {
    const last = series[series.length - 1];
    if (!last || !isFreshSample(last.ts, Date.now())) backfill();
  }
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
const skip = () => () => {};
const readEmpty = () => EMPTY;

export function useLiveTraffic(enabled = true): TrafficPoint[] {
  const all = useSyncExternalStore(enabled ? subscribe : skip, enabled ? read : readEmpty, readEmpty);
  return useMemo(() => currentSession(all), [all]);
}

/** 吞吐曲线数据源：本机走 1Hz 实时流（60s 滚动窗）；VPS 走节点轮询历史（窗口覆盖全部样本）。 */
export function useThroughput(
  history: TelemetryPoint[] | undefined,
  local: boolean,
): { data: TrafficPoint[]; spanMs: number; grow: boolean; tip: TrafficPoint | null } {
  const live = useLiveTraffic(local);
  return useMemo(() => {
    if (local) {
      const last = live[live.length - 1];
      return { data: live, spanMs: 60_000, grow: true, tip: last && isFreshSample(last.ts, Date.now()) ? last : null };
    }
    const data = (history ?? []).flatMap((pt) => (pt.xuiConnected === false ? [] : [{ ts: pt.ts, down: pt.vpsDownBps, up: pt.vpsUpBps }]));
    return { data, spanMs: data.length > 1 ? Math.max(60_000, data[data.length - 1].ts - data[0].ts) : 60_000, grow: false, tip: null };
  }, [history, live, local]);
}
