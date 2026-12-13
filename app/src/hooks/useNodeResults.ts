import { useCallback, useState } from "react";
import { withNodeResult } from "../lib/nodeResults";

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
