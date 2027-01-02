import type { ProxySnapshot, TelemetrySnapshot } from "../types/telemetry";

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

/** 切页时两个读者可能短暂重合，共用一个订阅，优先保证完整快照。 */
export function createTelemetryStores(
  deleted: ReadonlySet<string>,
  connect: (proxyOnly: boolean, store: Publish<ProxySnapshot>, beginRead: () => Publish<ProxySnapshot>) => () => void,
) {
  const readers = new Set<"full" | "proxy">();
  let stream: { proxyOnly: boolean; stop: () => void } | undefined;
  function sync() {
    const proxyOnly = !readers.has("full");
    if (readers.size && stream?.proxyOnly === proxyOnly) return;
    stream?.stop();
    stream = readers.size ? { proxyOnly, stop: connect(proxyOnly, store, beginRead) } : undefined;
  }
  function watch(view: "full" | "proxy") {
    return () => {
      readers.add(view);
      sync();
      return () => {
        readers.delete(view);
        sync();
      };
    };
  }
  const full = createNodeSnapshots<TelemetrySnapshot>(deleted, watch("full"));
  const proxy = createNodeSnapshots<ProxySnapshot>(deleted, watch("proxy"));
  function publish(detailed: Publish<TelemetrySnapshot>, overview: Publish<ProxySnapshot>): Publish<ProxySnapshot> {
    return (id, sample) => {
      if (isFullSnapshot(sample)) {
        detailed(id, sample);
        const { nodeId, timestamp, localShield, subscription } = sample;
        overview(id, { nodeId, timestamp, localShield, subscription });
      } else {
        overview(id, sample);
      }
    };
  }
  const store = publish(full.store, proxy.store);
  function beginRead() {
    return publish(full.beginRead(), proxy.beginRead());
  }
  return {
    full,
    proxy,
    store,
    beginRead,
    remove(id: string) {
      full.remove(id);
      proxy.remove(id);
    },
  };
}

export function isFullSnapshot(sample: ProxySnapshot): sample is TelemetrySnapshot {
  return "history" in sample && "clients" in sample;
}
