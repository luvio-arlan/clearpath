import { useCallback, useEffect, useRef, useState } from "react";
import { api, isTauriRuntime } from "../lib/tauri";
import { requestGate } from "../lib/requestGate";
import { mergeLogs, withSpeeds, type ConnRow } from "../lib/activity";
import { useVisibleInterval } from "./useVisibleInterval";
import type { CloseTarget, ConnectionsSnapshot, KernelLogBatch, KernelLogEntry, KernelLogLevel } from "../types/activity";

const preview = () => {
  if (import.meta.env.MODE === "desktop") throw new Error("预览数据仅供浏览器使用");
  return import("../lib/previewActivity");
};
const message = (e: unknown): string => (typeof e === "string" ? e : e instanceof Error ? e.message : "读取失败");

export function useConnections() {
  const [rows, setRows] = useState<ConnRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const mounted = useRef(false);
  const last = useRef<{ rows: ConnRow[]; at: number }>({ rows: [], at: 0 });
  const gate = useRef(requestGate());

  const refresh = useCallback(async () => {
    const request = gate.current.start();
    if (!request) return;
    try {
      const snap: ConnectionsSnapshot = isTauriRuntime() ? await api.proxyConnections() : (await preview()).previewConnections(Date.now());
      if (!request.current()) return;
      const now = Date.now();
      const next = withSpeeds(last.current.rows, snap.connections, last.current.at ? now - last.current.at : 0);
      last.current = { rows: next, at: now };
      setRows(next);
      setError(null);
    } catch (e) {
      if (!request.current()) return;
      last.current = { rows: [], at: 0 };
      setRows([]);
      setError(message(e));
    } finally {
      if (request.current()) setLoaded(true);
      request.finish();
    }
  }, []);

  useEffect(() => {
    const current = gate.current;
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
      current.invalidate();
    };
  }, [refresh]);
  useVisibleInterval(() => void refresh(), 1000);

  const close = useCallback(async (id: string) => {
    if (isTauriRuntime()) await api.proxyCloseConnection(id);
    else (await preview()).previewCloseConnection(id);
    gate.current.invalidate();
    setRows((rs) => rs.filter((r) => r.id !== id));
  }, []);

  const closeMatches = useCallback(
    async (targets: CloseTarget[]) => {
      try {
        if (isTauriRuntime()) return await api.proxyCloseConnections(targets);
        const demo = await preview();
        const live = new Map(demo.previewConnections(Date.now()).connections.map((c) => [c.id, c.startMs]));
        let confirmed = 0;
        for (const { id, startMs } of targets) {
          if (live.get(id) !== startMs) continue;
          demo.previewCloseConnection(id);
          confirmed++;
        }
        return { confirmed, skipped: targets.length - confirmed, failed: 0 };
      } finally {
        gate.current.invalidate();
        if (mounted.current && !document.hidden) void refresh();
      }
    },
    [refresh],
  );

  const closeAll = useCallback(async () => {
    if (isTauriRuntime()) await api.proxyCloseAllConnections();
    else (await preview()).previewCloseAll();
    gate.current.invalidate();
    last.current = { rows: [], at: 0 };
    setRows([]);
  }, []);

  return { rows, error, loaded, close, closeAll, closeMatches };
}

/** 后端只在被轮询时挂着 /logs 流；暂停时照常拉取（防止断流），只冻结展示。 */
export function useKernelLogs(level: KernelLogLevel) {
  const [entries, setEntries] = useState<KernelLogEntry[]>([]);
  const [connected, setConnected] = useState(false);
  const [paused, setPaused] = useState(false);
  const [frozen, setFrozen] = useState<KernelLogEntry[]>([]);
  const cursor = useRef(0);
  const gate = useRef(requestGate());
  // 后端默认收集 info 及以上。只在需要调试日志时扩大采集范围，筛选变化保留暂停快照和清空位置。
  const streamLevel = level === "debug" ? "debug" : "info";

  const pull = useCallback(async () => {
    const request = gate.current.start();
    if (!request) return;
    try {
      const batch: KernelLogBatch = isTauriRuntime()
        ? await api.proxyKernelLogs(cursor.current, streamLevel)
        : (await preview()).previewKernelLogs(cursor.current, streamLevel, Date.now());
      if (!request.current()) return;
      const tail = batch.entries[batch.entries.length - 1];
      if (tail) cursor.current = Math.max(cursor.current, tail.seq);
      setConnected(batch.connected);
      if (batch.entries.length > 0) setEntries((buf) => mergeLogs(buf, batch.entries));
    } catch {
      if (request.current()) setConnected(false);
    } finally {
      request.finish();
    }
  }, [streamLevel]);

  useEffect(() => {
    const current = gate.current;
    void pull();
    return current.invalidate;
  }, [pull]);
  useVisibleInterval(() => void pull(), 1000);

  const togglePause = useCallback(() => {
    setFrozen(paused ? [] : entries);
    setPaused(!paused);
  }, [entries, paused]);

  const clear = useCallback(() => {
    setEntries([]);
    setFrozen([]);
  }, []);

  return { entries: paused ? frozen : entries, connected, paused, togglePause, clear };
}
