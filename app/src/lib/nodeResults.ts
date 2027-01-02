export function withNodeResult<T>(results: Map<string, T>, nodeId: string, value: T, initial = false, timestamp?: (result: T) => number) {
  const prior = results.get(nodeId);
  if (prior !== undefined && (initial || (timestamp && timestamp(prior) > timestamp(value)))) return results;
  return new Map(results).set(nodeId, value);
}

/** 快照按节点缓存。切到不读取遥测的页面时仍接收样本，回来直接读取最新一份。 */
export function createNodeSnapshots<T extends { timestamp: number }>(deleted: ReadonlySet<string>) {
  const latest = new Map<string, T>();
  const listeners = new Map<string, Set<() => void>>();
  const notify = (id: string) => {
    const group = listeners.get(id);
    if (group) for (const fn of group) fn();
  };
  return {
    read: (id: string) => latest.get(id) ?? null,
    store(id: string, next: T, initial = false) {
      const prior = latest.get(id);
      if (deleted.has(id) || (prior && (initial || prior.timestamp > next.timestamp || prior === next))) return;
      latest.set(id, next);
      notify(id);
    },
    remove(id: string) {
      if (latest.delete(id)) notify(id);
    },
    subscribe(id: string, fn: () => void) {
      const group = listeners.get(id) ?? new Set<() => void>();
      listeners.set(id, group);
      group.add(fn);
      return () => {
        if (group.delete(fn) && !group.size) listeners.delete(id);
      };
    },
  };
}
