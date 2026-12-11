import { useEffect, useMemo, useSyncExternalStore } from "react";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { catalogGroups, leafDelay, resolveActiveGroup } from "../lib/lines";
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

// 模块级共享：代理页与托盘复用同一份线路目录，切页回来直接出数，后台静默刷新。
let st: LinesState = { catalog: null, selectedGroup: null, testing: false, switching: null, error: null };
let listening = false;
const listeners = new Set<() => void>();

const set = (patch: Partial<LinesState>) => {
  st = { ...st, ...patch };
  listeners.forEach((fn) => fn());
};

async function test(targetGroup?: string) {
  const group = resolveActiveGroup(st.catalog, targetGroup ?? st.selectedGroup)?.name;
  if (!group) return;
  set({ testing: true, error: null });
  try {
    const next = isTauriRuntime()
      ? await api.proxyTest(group)
      : await wait(1000)
          .then(previewCatalog)
          .then((c) => ({
            ...c,
            now: st.catalog?.now ?? c.now,
            leaf: st.catalog?.leaf ?? c.leaf,
            nodes: c.nodes.map((n) =>
              n.kind === "group" || n.kind === "direct"
                ? n
                : { ...n, delayMs: n.delayMs ? Math.max(12, n.delayMs + Math.round(Math.random() * 24 - 12)) : 0 }
            ),
          }));
    set({ catalog: next, testing: false });
  } catch (e) {
    set({ error: message(e), testing: false });
  }
}

async function load(autoTest: boolean) {
  try {
    const c = isTauriRuntime() ? await api.proxyCatalog() : await previewCatalog();
    const first = resolveActiveGroup(c, st.selectedGroup);
    set({ catalog: c, selectedGroup: first?.name ?? st.selectedGroup, error: null });
    if (autoTest && first && first.nodes.every((n) => n.kind === "group" || n.kind === "direct" || n.delayMs == null || n.delayMs <= 0)) {
      void test(first.name);
    }
  } catch (e) {
    set({ error: message(e) });
  }
}

async function select(name: string): Promise<boolean> {
  const prev = st.catalog;
  const target = resolveActiveGroup(prev, st.selectedGroup);
  if (!prev || !target || st.switching || target.now === name) return target?.now === name;
  const picked = target.nodes.find((n) => n.name === name);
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
    return true;
  } catch (e) {
    set({ catalog: prev, error: message(e), switching: null });
    return false;
  }
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  if (!listening && isTauriRuntime()) {
    listening = true;
    subscribeEvent<EngineStatus>("engine://state", () => void load(false)).catch(() => {
      listening = false;
    });
  }
  return () => {
    listeners.delete(fn);
  };
}

const read = () => st;
const selectGroup = (name: string | null) => set({ selectedGroup: name });
const refresh = () => load(false);

export function useLines() {
  const s = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    void load(st.catalog == null);
  }, []);
  const groups = useMemo(() => catalogGroups(s.catalog), [s.catalog]);
  const activeGroup = useMemo(() => resolveActiveGroup(s.catalog, s.selectedGroup), [s.catalog, s.selectedGroup]);
  return { ...s, groups, activeGroup, selectGroup, refresh, test, select };
}

/** 当前实际出站线路的最近一次实测延迟（与左侧 VPS 节点选择无关）。 */
export function useCurrentLineDelay(): number | null {
  const s = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    if (st.catalog == null) void load(true);
  }, []);
  return leafDelay(s.catalog);
}
