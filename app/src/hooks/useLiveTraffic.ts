import { useSyncExternalStore } from "react";
import { isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { appendSample, type TrafficPoint } from "../lib/trafficChart";
import type { LiveTrafficEvent } from "../types/telemetry";

const KEEP_MS = 3 * 60_000;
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
  void subscribeEvent<LiveTrafficEvent>("cockpit://live-traffic", (ev) => ingest({ ts: ev.ts, down: ev.downBps, up: ev.upBps }))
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

/** 本机 1Hz 实时速率（模块级缓冲，切页后保留最近 3 分钟）。 */
export function useLiveTraffic(): TrafficPoint[] {
  return useSyncExternalStore(subscribe, read, read);
}
