import { useCallback, useEffect, useSyncExternalStore } from "react";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import type { ExitProfileSnapshot } from "../types/engine";

interface ExitState {
  profile: ExitProfileSnapshot | null;
  loading: boolean;
  error: string | null;
}

// 模块级缓存：切页回来直接复用上次结果，不再骨架屏 + 重新探测；出口变化由后端事件驱动刷新。
let state: ExitState = { profile: null, loading: false, error: null };
let lastKey: string | null = null;
let seq = 0;
let listening = false;
const listeners = new Set<() => void>();

const set = (patch: Partial<ExitState>) => {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
};

async function previewProfile(force: boolean): Promise<ExitProfileSnapshot> {
  const { buildPreviewExitProfile } = await import("../lib/preview");
  await new Promise((r) => window.setTimeout(r, force ? 360 : 80));
  return buildPreviewExitProfile();
}

async function probe(force: boolean) {
  const id = ++seq;
  set({ loading: true, error: null });
  try {
    const next = isTauriRuntime() ? await api.probeExitProfile(force) : await previewProfile(force);
    if (seq === id) set({ profile: next, error: next.error, loading: false });
  } catch (e) {
    if (seq === id) set({ error: typeof e === "string" ? e : "出口画像探测失败", loading: false });
  }
}

function ensureListener() {
  if (listening || !isTauriRuntime()) return;
  listening = true;
  subscribeEvent<ExitProfileSnapshot | null>("cockpit://exit-profile-updated", (next) => {
    if (next) set({ profile: next, error: next.error });
    else window.setTimeout(() => void probe(false), 420);
  }).catch(() => {
    listening = false;
  });
}

function subscribe(fn: () => void) {
  ensureListener();
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

const snapshot = () => state;

/** 只读订阅出口画像（侧栏标注出口 VPS 用），不触发探测。 */
export function useExitSnapshot(): ExitProfileSnapshot | null {
  return useSyncExternalStore(subscribe, snapshot).profile;
}

function isUsableProfile(p: ExitProfileSnapshot | null): boolean {
  if (!p || p.error || p.partial) return false;
  if (p.mode !== "direct" && p.overseas && p.aiServices.length > 0 && p.aiServices.every((s) => s.latencyMs == null)) {
    return false;
  }
  return true;
}

/** triggerKey 为 null（引擎状态尚未就绪）时不探测，避免初始占位状态误触发一轮重测。 */
export function useExitProfile(triggerKey: string | null) {
  const current = useSyncExternalStore(subscribe, snapshot);

  useEffect(() => {
    if (triggerKey == null || (lastKey === triggerKey && isUsableProfile(state.profile))) return;
    const timer = window.setTimeout(
      () => {
        lastKey = triggerKey;
        void probe(false);
      },
      lastKey === null ? 0 : 320
    );
    return () => window.clearTimeout(timer);
  }, [triggerKey]);

  const refresh = useCallback(() => probe(true), []);
  return { ...current, refresh };
}

/** 规则页等旁路视图：复用同一份缓存，没有结果时才补探一次，不参与 triggerKey 节流。 */
export function useExitState() {
  const current = useSyncExternalStore(subscribe, snapshot);
  useEffect(() => {
    if (!state.profile && !state.loading) void probe(false);
  }, []);
  const refresh = useCallback(() => probe(true), []);
  return { ...current, refresh };
}
