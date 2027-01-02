import { useCallback, useState, useSyncExternalStore } from "react";
import { type createNodeSnapshots, withNodeResult } from "../lib/nodeResults";
import type { TelemetrySnapshot } from "../types/telemetry";

export type NodeSnapshots = ReturnType<typeof createNodeSnapshots<TelemetrySnapshot>>;

export function useNodeSnapshot(snapshots: NodeSnapshots, nodeId: string | null) {
  const subscribe = useCallback((fn: () => void) => (nodeId == null ? () => {} : snapshots.subscribe(nodeId, fn)), [snapshots, nodeId]);
  const read = () => (nodeId == null ? null : snapshots.read(nodeId));
  return useSyncExternalStore(subscribe, read, read);
}

export function useNodeResults<T>(activeId: string, deleted: Set<string>, timestamp?: (result: T) => number) {
  const [results, setResults] = useState(() => new Map<string, T>());
  const store = useCallback(
    (id: string, value: T, initial = false) => {
      if (!deleted.has(id)) setResults((prev) => withNodeResult(prev, id, value, initial, timestamp));
    },
    [deleted, timestamp],
  );
  const remove = useCallback((id: string) => {
    setResults((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  }, []);
  return [results.get(activeId), store, remove] as const;
}
