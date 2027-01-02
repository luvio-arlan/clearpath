import { useEffect, useMemo, useReducer, useSyncExternalStore } from "react";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { subscribeVisible, whileVisible } from "../lib/visibility";
import {
  appendSample,
  currentSession,
  isFreshSample,
  LIVE_GAP_MS,
  localRate,
  mergeTrafficSeries,
  vpsTraffic,
  type ChartTrafficPoint,
  type TrafficPoint,
} from "../lib/trafficChart";
import type { LiveTrafficEvent, TelemetryPoint, TelemetrySnapshot } from "../types/telemetry";
import { reportError } from "../lib/report";

const KEEP_MS = 10 * 60_000;
const BACKFILL_COOLDOWN_MS = 500;
const EMPTY: TrafficPoint[] = [];
const isPanel = () => new URLSearchParams(window.location.search).get("view") === "popover";

let series: TrafficPoint[] = EMPTY;
let stop: (() => void) | null = null;
let backfillId = 0;
let lastBackfillAt = 0;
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

function backfill(force = false, active?: () => boolean) {
  if (!isTauriRuntime()) return;
  const now = Date.now();
  if (!force && now >= lastBackfillAt && now - lastBackfillAt < BACKFILL_COOLDOWN_MS) return;
  const id = ++backfillId;
  lastBackfillAt = now;
  void api
    .getLiveTrafficHistory()
    .then((events) => {
      if (id !== backfillId || !listeners.size || !events.length || (active && !active()) || (document.hidden && !isPanel())) return;
      // Live samples keep flowing during a slow IPC read. Only use history to fill gaps.
      const end = Date.now();
      const history = events.filter((ev) => ev.ts <= end && ev.ts >= end - KEEP_MS).map(toPoint);
      const merged = mergeTrafficSeries(history, series);
      if (merged !== series) {
        series = merged.filter((pt) => pt.ts >= end - KEEP_MS && pt.ts <= end);
        notify();
      }
    })
    .catch(reportError("traffic.backfill"));
}

function ingest(pt: TrafficPoint) {
  const last = series[series.length - 1];
  appendNow(pt);
  if (last && pt.ts - last.ts > LIVE_GAP_MS) backfill(true);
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
  const page = isPanel() ? null : document;
  if (!isTauriRuntime()) {
    return whileVisible(() => {
      const now = Date.now();
      series = Array.from({ length: 71 }, (_, i) => previewSample(now - (70 - i) * 1000));
      notify();
      const id = window.setInterval(() => appendNow(previewSample(Date.now())), 1000);
      return () => window.clearInterval(id);
    }, page);
  }
  let alive = true;
  const traffic = subscribeVisible<LiveTrafficEvent>(
    (receive) => subscribeEvent("cockpit://live-traffic", receive),
    (ev) => ingest(toPoint(ev)),
    (_, active) => backfill(true, active),
    reportError("traffic.subscribe"),
    page,
  );
  let unlistenPopover: (() => void) | undefined;
  if (!page) {
    void subscribeEvent<{ open?: boolean } | boolean>("cockpit://popover-visibility", (payload) => {
      if (alive && (typeof payload === "boolean" ? payload : payload?.open)) backfill(true);
    })
      .then((fn) => {
        if (alive) unlistenPopover = fn;
        else fn();
      })
      .catch(reportError("traffic.history"));
  }
  const syncIfStale = () => {
    if (!alive || page?.hidden) return;
    const last = series[series.length - 1];
    if (!last || !isFreshSample(last.ts, Date.now())) backfill();
  };
  window.addEventListener("focus", syncIfStale);
  return () => {
    alive = false;
    backfillId++;
    traffic.stop();
    unlistenPopover?.();
    window.removeEventListener("focus", syncIfStale);
  };
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  if (!stop) stop = start();
  else if (!document.hidden || isPanel()) {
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

function useLiveTraffic(enabled: boolean): TrafficPoint[] {
  const all = useSyncExternalStore(enabled ? subscribe : skip, enabled ? read : readEmpty, readEmpty);
  return useMemo(() => currentSession(all), [all]);
}

/** 吞吐曲线数据源：本机走 1Hz 实时流（60s 滚动窗）；VPS 走节点轮询历史（窗口覆盖全部样本）。 */
export function useThroughput(
  history: TelemetryPoint[] | undefined,
  local: boolean,
  snapshot: TelemetrySnapshot | null,
): { data: ChartTrafficPoint[]; spanMs: number; grow: boolean; tip: TrafficPoint | null } {
  const live = useLiveTraffic(local);
  const data = useMemo(() => (local ? live : vpsTraffic(history ?? [])), [history, live, local]);
  const last = live[live.length - 1];
  const tip = local ? localRate(last, snapshot, Date.now()) : null;
  const stamp = tip?.ts;
  const [, expire] = useReducer((v: number) => v + 1, 0);
  // The last reading must expire even if both the stream and polling stop together.
  useEffect(() => {
    if (stamp == null) return;
    const timer = window.setTimeout(expire, Math.max(0, stamp + LIVE_GAP_MS + 1 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [stamp]);
  const spanMs = local ? 60_000 : Math.max(60_000, (data[data.length - 1]?.ts ?? 0) - (data[0]?.ts ?? 0));
  return { data, spanMs, grow: local, tip };
}
