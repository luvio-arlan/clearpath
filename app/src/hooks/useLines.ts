import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import {
  AUTO_PROBE_INTERVAL_MS,
  RESUME_PROBE_STALE_MS,
  catalogGroups,
  leafDelay,
  resolveActiveGroup,
  shouldAutoProbe,
} from "../lib/lines";
import { requestGate } from "../lib/requestGate";
import type { EngineStatus, ProxyCatalog } from "../types/engine";

const message = (e: unknown): string => (typeof e === "string" ? e : e instanceof Error ? e.message : "操作失败");
const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

async function previewCatalog(): Promise<ProxyCatalog> {
  const { buildPreviewCatalog } = await import("../lib/preview");
  return buildPreviewCatalog();
}

interface LinesState {
  catalog: ProxyCatalog | null;
  selectedGroup: string | null;
  testing: boolean;
  switching: string | null;
  error: string | null;
}

// 模块级共享：代理页与托盘复用同一份线路目录，切页回来直接出数，前台按周期静默测速保鲜。
let st: LinesState = { catalog: null, selectedGroup: null, testing: false, switching: null, error: null };
let listening = false;
const catalogReads = requestGate();
let route = 0;
let probing: { group: string; version: number } | null = null;
let queuedTest: string | null = null;
let refreshAfterSwitch = false;
let lastLoadedAt = 0;
let lastProbedAt = 0;
let pollTimer: number | null = null;
const listeners = new Set<() => void>();

const set = (patch: Partial<LinesState>) => {
  st = { ...st, ...patch };
  listeners.forEach((fn) => fn());
};

const isDocHidden = () => typeof document !== "undefined" && document.hidden;

async function test(targetGroup?: string, silent = false) {
  const group = resolveActiveGroup(st.catalog, targetGroup ?? st.selectedGroup)?.name;
  if (!group || st.switching) return;
  if (probing) {
    if (!silent) {
      queuedTest = group !== probing.group || route !== probing.version ? group : null;
      set({ testing: true, error: null });
    }
    return;
  }
  const version = route;
  probing = { group, version };
  if (!silent) set({ testing: true, error: null });
  try {
    const next = isTauriRuntime()
      ? await api.proxyTest(group)
      : await wait(silent ? 200 : 1000).then(() => st.catalog ?? previewCatalog());
    if (version !== route) return;
    lastProbedAt = Date.now();
    set({ catalog: next });
  } catch (e) {
    if (version === route && (!silent || st.testing)) set({ error: message(e) });
  } finally {
    probing = null;
    const queued = queuedTest;
    queuedTest = null;
    if (st.testing) set({ testing: false });
    if (queued && listeners.size && !isDocHidden() && catalogGroups(st.catalog).some((item) => item.name === queued)) void test(queued);
  }
}

function maybeAutoProbe(minIntervalMs = AUTO_PROBE_INTERVAL_MS, targetGroup?: string) {
  const canProbe = shouldAutoProbe({
    connected: Boolean(st.catalog?.connected),
    hidden: isDocHidden(),
    busy: !!probing || st.switching != null,
    lastProbedAt,
    now: Date.now(),
    minIntervalMs,
  });
  if (canProbe) void test(targetGroup, true);
}

async function load(probeMode: "if-stale" | "force") {
  const force = probeMode === "force";
  if (st.switching) {
    refreshAfterSwitch = true;
    return;
  }
  if (!force && st.catalog && Date.now() >= lastLoadedAt && Date.now() - lastLoadedAt < 1500) return;
  const request = catalogReads.start(force);
  if (!request) return;
  route++;
  try {
    const c = isTauriRuntime() ? await api.proxyCatalog() : st.catalog ?? await previewCatalog();
    if (!request.current()) return;
    lastLoadedAt = Date.now();
    const first = resolveActiveGroup(c, st.selectedGroup);
    set({ catalog: c, selectedGroup: first?.name ?? st.selectedGroup, error: null });
    if (!first || !c.connected) return;
    if (force) {
      maybeAutoProbe(RESUME_PROBE_STALE_MS, first.name);
    } else if (probeMode === "if-stale") {
      maybeAutoProbe(AUTO_PROBE_INTERVAL_MS, first.name);
    }
  } catch (e) {
    if (request.current()) set({ error: message(e) });
  } finally {
    request.finish();
  }
}

async function select(name: string, group?: string): Promise<boolean> {
  const prev = st.catalog;
  const target = resolveActiveGroup(prev, group ?? st.selectedGroup);
  if (!prev || !target || st.switching || target.now === name) return target?.now === name;
  const picked = target.nodes.find((n) => n.name === name);
  if (!picked || (group && target.name !== group)) return false;
  catalogReads.invalidate();
  route++;
  const nextLeaf = picked?.kind === "group" ? target.leaf : picked?.kind === "direct" ? null : name;
  const updatedGroups = (prev.groups ?? []).map((g) => (g.name === target.name ? { ...g, now: name, leaf: nextLeaf } : g));
  set({
    switching: name,
    error: null,
    catalog: {
      ...prev,
      now: prev.group === target.name ? name : prev.now,
      leaf: prev.group === target.name ? nextLeaf : prev.leaf,
      groups: updatedGroups.length > 0 ? updatedGroups : prev.groups,
    },
  });
  try {
    const next = isTauriRuntime() ? await api.proxySelect(target.name, name) : await wait(280).then(() => st.catalog ?? prev);
    set({ catalog: next, switching: null });
    if (!refreshAfterSwitch) void test(target.name, true);
    return true;
  } catch (e) {
    set({ catalog: prev, error: message(e), switching: null });
    return false;
  } finally {
    if (refreshAfterSwitch) {
      refreshAfterSwitch = false;
      void load("force");
    }
  }
}

const onResume = () => {
  if (isDocHidden()) return;
  if (!st.catalog?.connected || Date.now() - lastLoadedAt >= RESUME_PROBE_STALE_MS) void load("if-stale");
  else maybeAutoProbe(RESUME_PROBE_STALE_MS);
};

function startAutoProbe() {
  if (pollTimer != null || typeof window === "undefined") return;
  pollTimer = window.setInterval(() => maybeAutoProbe(AUTO_PROBE_INTERVAL_MS), AUTO_PROBE_INTERVAL_MS);
  document.addEventListener("visibilitychange", onResume);
  window.addEventListener("focus", onResume);
}

function stopAutoProbe() {
  if (pollTimer == null || typeof window === "undefined") return;
  window.clearInterval(pollTimer);
  pollTimer = null;
  document.removeEventListener("visibilitychange", onResume);
  window.removeEventListener("focus", onResume);
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  startAutoProbe();
  if (!listening && isTauriRuntime()) {
    listening = true;
    subscribeEvent<EngineStatus>("engine://state", () => {
      lastLoadedAt = 0;
      if (listeners.size && !isDocHidden()) void load("force");
      else {
        route++;
        catalogReads.invalidate();
      }
    }).catch(() => {
      listening = false;
    });
  }
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0) stopAutoProbe();
  };
}

const read = () => st;
const selectGroup = (name: string | null) => set({ selectedGroup: name });
const refresh = () => load("force");
const manualTest = (targetGroup?: string) => test(targetGroup, false);

export function useLines(primaryOnly = false) {
  const s = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    if (primaryOnly && st.selectedGroup !== null) selectGroup(null);
    void load("if-stale");
  }, [primaryOnly]);
  const groups = useMemo(() => catalogGroups(s.catalog), [s.catalog]);
  const activeGroup = useMemo(() => resolveActiveGroup(s.catalog, primaryOnly ? null : s.selectedGroup), [s.catalog, s.selectedGroup, primaryOnly]);
  const pick = useCallback((name: string) => select(name, activeGroup?.name), [activeGroup?.name]);
  return {
    ...s, groups, activeGroup, selectGroup, refresh,
    test: () => manualTest(activeGroup?.name),
    select: pick,
  };
}

/** 当前实际出站线路的最近一次实测延迟（与左侧 VPS 节点选择无关）。 */
export function useCurrentLineDelay(): number | null {
  const s = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    void load("if-stale");
  }, []);
  return leafDelay(s.catalog);
}
