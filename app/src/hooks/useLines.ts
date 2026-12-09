import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { catalogGroups, resolveActiveGroup } from "../lib/lines";
import type { EngineStatus, ProxyCatalog } from "../types/engine";

const message = (e: unknown): string => (typeof e === "string" ? e : e instanceof Error ? e.message : "操作失败");
const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

async function previewCatalog(): Promise<ProxyCatalog> {
  const { buildPreviewCatalog } = await import("../lib/preview");
  return buildPreviewCatalog();
}

/** Line catalog for the picker: loads on mount, auto-refreshes when engine state changes, and supports multi-group selectors. */
export function useLines() {
  const [catalog, setCatalog] = useState<ProxyCatalog | null>(null);
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<ProxyCatalog | null>(null);
  ref.current = catalog;
  const groupRef = useRef<string | null>(null);
  groupRef.current = selectedGroup;
  const alive = useRef(true);

  const test = useCallback(async (targetGroup?: string) => {
    const active = resolveActiveGroup(ref.current, targetGroup ?? groupRef.current);
    const group = active?.name;
    if (!group) return;
    setTesting(true);
    setError(null);
    try {
      const next = isTauriRuntime()
        ? await api.proxyTest(group)
        : await wait(1000)
            .then(previewCatalog)
            .then((c) => ({
              ...c,
              now: ref.current?.now ?? c.now,
              leaf: ref.current?.leaf ?? c.leaf,
              nodes: c.nodes.map((n) =>
                n.kind === "group" || n.kind === "direct"
                  ? n
                  : { ...n, delayMs: n.delayMs ? Math.max(12, n.delayMs + Math.round(Math.random() * 24 - 12)) : 0 }
              ),
            }));
      if (alive.current) setCatalog(next);
    } catch (e) {
      if (alive.current) setError(message(e));
    } finally {
      if (alive.current) setTesting(false);
    }
  }, []);

  const load = useCallback(
    async (autoTest: boolean) => {
      try {
        const c = isTauriRuntime() ? await api.proxyCatalog() : await previewCatalog();
        if (!alive.current) return;
        setCatalog(c);
        ref.current = c;
        const first = resolveActiveGroup(c, groupRef.current);
        if (first && first.name !== groupRef.current) setSelectedGroup(first.name);
        if (autoTest && first && first.nodes.every((n) => n.kind === "group" || n.kind === "direct" || n.delayMs == null)) {
          void test(first.name);
        }
      } catch (e) {
        if (alive.current) setError(message(e));
      }
    },
    [test]
  );

  useEffect(() => {
    alive.current = true;
    void load(true);
    if (!isTauriRuntime()) {
      return () => {
        alive.current = false;
      };
    }
    let unlisten: (() => void) | null = null;
    subscribeEvent<EngineStatus>("engine://state", () => {
      if (alive.current) void load(false);
    })
      .then((fn) => {
        if (alive.current) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive.current = false;
      unlisten?.();
    };
  }, [load]);

  const groups = useMemo(() => catalogGroups(catalog), [catalog]);
  const activeGroup = useMemo(() => resolveActiveGroup(catalog, selectedGroup), [catalog, selectedGroup]);

  const select = useCallback(
    async (name: string): Promise<boolean> => {
      const prev = ref.current;
      const target = resolveActiveGroup(prev, groupRef.current);
      if (!prev || !target || switching || target.now === name) return target?.now === name;
      const picked = target.nodes.find((n) => n.name === name);
      const nextLeaf = picked?.kind === "group" ? target.leaf : picked?.kind === "direct" ? null : name;
      setSwitching(name);
      setError(null);
      const updatedGroups = (prev.groups ?? []).map((g) =>
        g.name === target.name ? { ...g, now: name, leaf: nextLeaf } : g
      );
      setCatalog({
        ...prev,
        now: prev.group === target.name ? name : prev.now,
        leaf: prev.group === target.name ? nextLeaf : prev.leaf,
        groups: updatedGroups.length > 0 ? updatedGroups : prev.groups,
      });
      try {
        const next = isTauriRuntime()
          ? await api.proxySelect(target.name, name)
          : await wait(280).then(() => ref.current ?? prev);
        if (alive.current) setCatalog(next);
        return true;
      } catch (e) {
        if (alive.current) {
          setCatalog(prev);
          setError(message(e));
        }
        return false;
      } finally {
        if (alive.current) setSwitching(null);
      }
    },
    [switching]
  );

  return {
    catalog,
    groups,
    activeGroup,
    selectGroup: setSelectedGroup,
    testing,
    switching,
    error,
    refresh: () => load(false),
    test,
    select,
  };
}
