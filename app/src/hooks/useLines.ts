import { useCallback, useEffect, useRef, useState } from "react";
import { api, isTauriRuntime } from "../lib/tauri";
import type { ProxyCatalog } from "../types/engine";

const message = (e: unknown): string => (typeof e === "string" ? e : e instanceof Error ? e.message : "操作失败");
const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

async function previewCatalog(): Promise<ProxyCatalog> {
  const { buildPreviewCatalog } = await import("../lib/preview");
  return buildPreviewCatalog();
}

/** Line catalog for the picker: loads on mount, tests once if nothing was ever measured. */
export function useLines() {
  const [catalog, setCatalog] = useState<ProxyCatalog | null>(null);
  const [testing, setTesting] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<ProxyCatalog | null>(null);
  ref.current = catalog;
  const alive = useRef(true);

  const test = useCallback(async () => {
    const group = ref.current?.group;
    if (!group) return;
    setTesting(true);
    setError(null);
    try {
      const next = isTauriRuntime()
        ? await api.proxyTest(group)
        : await wait(1200).then(previewCatalog).then((c) => ({
            ...c,
            now: ref.current?.now ?? c.now,
            leaf: ref.current?.leaf ?? c.leaf,
            nodes: c.nodes.map((n) => (n.kind === "group" ? n : { ...n, delayMs: n.delayMs ? n.delayMs + Math.round(Math.random() * 24 - 12) : 0 })),
          }));
      if (alive.current) setCatalog(next);
    } catch (e) {
      if (alive.current) setError(message(e));
    } finally {
      if (alive.current) setTesting(false);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    (isTauriRuntime() ? api.proxyCatalog() : previewCatalog())
      .then((c) => {
        if (!alive.current) return;
        setCatalog(c);
        ref.current = c;
        if (c.group && c.nodes.every((n) => n.kind === "group" || n.delayMs == null)) void test();
      })
      .catch((e) => alive.current && setError(message(e)));
    return () => {
      alive.current = false;
    };
  }, [test]);

  const select = useCallback(async (name: string): Promise<boolean> => {
    const prev = ref.current;
    if (!prev?.group || switching || prev.now === name) return prev?.now === name;
    const picked = prev.nodes.find((n) => n.name === name);
    setSwitching(name);
    setError(null);
    setCatalog({ ...prev, now: name, leaf: picked?.kind === "group" ? prev.leaf : name });
    try {
      const next = isTauriRuntime() ? await api.proxySelect(prev.group, name) : await wait(320).then(() => ref.current ?? prev);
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
  }, [switching]);

  return { catalog, testing, switching, error, test, select };
}
