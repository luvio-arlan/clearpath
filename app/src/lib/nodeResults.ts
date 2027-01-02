export function withNodeResult<T>(results: Map<string, T>, nodeId: string, value: T, initial = false, timestamp?: (result: T) => number) {
  const prior = results.get(nodeId);
  if (prior !== undefined && (initial || (timestamp && timestamp(prior) > timestamp(value)))) return results;
  return new Map(results).set(nodeId, value);
}

type Publish<T> = (id: string, value: T) => void;

/** Retry a rejected cache read only while the active listener still has no sample. */
export async function replaySnapshot<T>(
  read: () => Promise<T | null>,
  waiting: () => boolean,
  delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
): Promise<T | null> {
  for (const ms of [250, 1000]) {
    try {
      return await read();
    } catch {
      if (!waiting()) return null;
      await delay(ms);
      if (!waiting()) return null;
    }
  }
  return read();
}

/** 服务始终保留最新快照。当前窗口有读者时才订阅，切回时再补读。 */
export function createNodeSnapshots<T extends { timestamp: number }>(
  deleted: ReadonlySet<string>,
  connect?: (store: Publish<T>, beginRead: () => Publish<T>) => () => void,
) {
  let disconnect: (() => void) | undefined;
  let sequence = 0;
  const latest = new Map<string, { value: T; order: number }>();
  const listeners = new Map<string, Set<() => void>>();
  const notify = (id: string) => {
    const group = listeners.get(id);
    if (group) for (const fn of group) fn();
  };
  function store(id: string, next: T, initial = false, order = ++sequence) {
    const prior = latest.get(id);
    if (deleted.has(id) || (prior && (initial || prior.value.timestamp > next.timestamp))) return;
    // 防护状态可以就地更新同一采样，迟到的补读不能覆盖发起后收到的更新。
    if (prior && prior.value.timestamp === next.timestamp && prior.order > order) return;
    latest.set(id, { value: next, order });
    if (prior?.value !== next) notify(id);
  }
  function beginRead(): Publish<T> {
    const order = ++sequence;
    return (id, next) => store(id, next, false, order);
  }
  return {
    read: (id: string) => latest.get(id)?.value ?? null,
    store,
    beginRead,
    remove(id: string) {
      if (latest.delete(id)) notify(id);
    },
    subscribe(id: string, fn: () => void) {
      const group = listeners.get(id) ?? new Set<() => void>();
      listeners.set(id, group);
      group.add(fn);
      disconnect ??= connect?.(store, beginRead);
      return () => {
        if (!group.delete(fn) || group.size) return;
        listeners.delete(id);
        if (listeners.size === 0) {
          disconnect?.();
          disconnect = undefined;
        }
      };
    },
  };
}
