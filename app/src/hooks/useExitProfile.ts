import { useCallback, useEffect, useSyncExternalStore } from "react";
import { api, browserPreview, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { isUsableProfile } from "../lib/exitProfile";
import type { ExitProfileSnapshot } from "../types/engine";

interface ExitState {
  revision: number;
  profile: ExitProfileSnapshot | null;
  loading: boolean;
  error: string | null;
}

// 模块级缓存：切页回来直接复用上次结果，不再骨架屏 + 重新探测；出口变化由后端事件驱动刷新。
let state: ExitState = { revision: 0, profile: null, loading: false, error: null };
let lastKey: string | null = null;
let seq = 0;
let listening = false;
const listeners = new Set<() => void>();

const set = (patch: Partial<ExitState>) => {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
};

async function previewProfile(force: boolean): Promise<ExitProfileSnapshot> {
  const { buildPreviewExitProfile } = await browserPreview();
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
    else {
      seq++;
      lastKey = null;
      set({ revision: state.revision + 1, profile: null, error: null, loading: false });
    }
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
const profile = () => state.profile;

/** 只读订阅出口画像（侧栏标注出口 VPS 用），不触发探测。 */
export function useExitSnapshot(): ExitProfileSnapshot | null {
  return useSyncExternalStore(subscribe, profile, profile);
}

function useDemand(triggerKey: string | null, fallback = false) {
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision 变化时重新安排检查，检查本身读模块级状态
  useEffect(() => {
    if (triggerKey == null) return;
    let timer = 0;
    const check = () => {
      if (document.hidden) return;
      const switched = !fallback && lastKey !== null && lastKey !== triggerKey;
      if (state.loading && !switched) return;
      if (switched) set({ profile: null, error: null });
      if ((fallback || lastKey === triggerKey) && isUsableProfile(state.profile)) return;
      if (!fallback) lastKey = triggerKey;
      void probe(false);
    };
    const schedule = () => {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(check, lastKey || state.revision ? 320 : 0);
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    window.addEventListener("focus", schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
      window.removeEventListener("focus", schedule);
    };
  }, [triggerKey, current.revision, fallback]);

  const refresh = useCallback(() => {
    if (!state.loading) void probe(true);
  }, []);
  return { ...current, refresh };
}

export function useExitProfile(triggerKey: string | null) {
  return useDemand(triggerKey);
}

export function useExitState() {
  return useDemand("rules", true);
}
