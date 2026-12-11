import { useCallback, useEffect, useRef, useState } from "react";
import { api, isTauriRuntime } from "../lib/tauri";
import { mergeLogs, withSpeeds, type ConnRow } from "../lib/activity";
import { useVisibleInterval } from "./useVisibleInterval";
import type { ConnectionsSnapshot, KernelLogBatch, KernelLogEntry, KernelLogLevel } from "../types/activity";

const preview = () => import("../lib/previewActivity");
const message = (e: unknown): string => (typeof e === "string" ? e : e instanceof Error ? e.message : "读取失败");

export function useConnections() {
  const [rows, setRows] = useState<ConnRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const last = useRef<{ rows: ConnRow[]; at: number }>({ rows: [], at: 0 });
  const busy = useRef(false);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const snap: ConnectionsSnapshot = isTauriRuntime() ? await api.proxyConnections() : (await preview()).previewConnections(Date.now());
      const now = Date.now();
      const next = withSpeeds(last.current.rows, snap.connections, last.current.at ? now - last.current.at : 0);
      last.current = { rows: next, at: now };
      setRows(next);
      setError(null);
    } catch (e) {
      last.current = { rows: [], at: 0 };
      setRows([]);
      setError(message(e));
    } finally {
      busy.current = false;
      setLoaded(true);
    }
  }, []);

  useEffect(() => void refresh(), [refresh]);
  useVisibleInterval(() => void refresh(), 1000);

  const close = useCallback(async (id: string) => {
    if (isTauriRuntime()) await api.proxyCloseConnection(id);
    else (await preview()).previewCloseConnection(id);
    setRows((rs) => rs.filter((r) => r.id !== id));
  }, []);

  const closeAll = useCallback(async () => {
    if (isTauriRuntime()) await api.proxyCloseAllConnections();
    else (await preview()).previewCloseAll();
    last.current = { rows: [], at: 0 };
    setRows([]);
  }, []);

  return { rows, error, loaded, close, closeAll };
}

/** 后端只在被轮询时挂着 /logs 流；暂停时照常拉取（防止断流），只冻结展示。 */
export function useKernelLogs(level: KernelLogLevel) {
  const [entries, setEntries] = useState<KernelLogEntry[]>([]);
  const [connected, setConnected] = useState(false);
  const [paused, setPaused] = useState(false);
  const [frozen, setFrozen] = useState<KernelLogEntry[]>([]);
  const cursor = useRef(0);
  const busy = useRef(false);

  const pull = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const batch: KernelLogBatch = isTauriRuntime()
        ? await api.proxyKernelLogs(cursor.current, level)
        : (await preview()).previewKernelLogs(cursor.current, level, Date.now());
      const tail = batch.entries[batch.entries.length - 1];
      if (tail) cursor.current = Math.max(cursor.current, tail.seq);
      setConnected(batch.connected);
      if (batch.entries.length > 0) setEntries((buf) => mergeLogs(buf, batch.entries));
    } catch {
      setConnected(false);
    } finally {
      busy.current = false;
    }
  }, [level]);

  useEffect(() => {
    cursor.current = 0;
    setEntries([]);
    void pull();
  }, [pull]);
  useVisibleInterval(() => void pull(), 1000);

  const togglePause = useCallback(() => {
    setPaused((p) => {
      if (!p) setFrozen(entries);
      return !p;
    });
  }, [entries]);

  const clear = useCallback(() => {
    setEntries([]);
    setFrozen([]);
  }, []);

  return { entries: paused ? frozen : entries, connected, paused, togglePause, clear };
}
