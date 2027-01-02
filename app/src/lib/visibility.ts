// A non-activating menu-bar panel can still report hidden when opened. Its
// native lifecycle already controls mounting, so pass null for that surface.
type Page = (EventTarget & { readonly hidden: boolean }) | null;

export function whileVisible(start: (resumed: boolean) => () => void, page: Page = document) {
  let stop: (() => void) | undefined;
  const sync = () => {
    if (page?.hidden) {
      stop?.();
      stop = undefined;
    } else {
      stop ??= start(true);
    }
  };
  if (!page?.hidden) stop = start(false);
  page?.addEventListener("visibilitychange", sync);
  return () => {
    page?.removeEventListener("visibilitychange", sync);
    stop?.();
    stop = undefined;
  };
}

/** Keep the original deadline across short hides, never queue missed polls. */
export function visibleInterval(fn: () => void, ms: number, page: Page = document, onResume?: () => void) {
  let last = Date.now();
  return whileVisible((resumed) => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (page?.hidden) return;
      last = Date.now();
      timer = setTimeout(tick, ms);
      fn();
    };
    const now = Date.now();
    const due = now < last || now - last >= ms;
    if (due) last = now;
    timer = setTimeout(tick, ms - (now - last));
    if (resumed && onResume) onResume();
    else if (due) fn();
    return () => clearTimeout(timer);
  }, page);
}

/** Register before replaying the cache. A hide can race both async operations. */
export function subscribeVisible<T>(
  listen: (receive: (value: T) => void) => Promise<() => void>,
  publish: (value: T) => void,
  replay: (resumed: boolean, active: () => boolean) => void,
  onError: (err: unknown) => void,
  page: Page = document,
) {
  let ready = Promise.resolve();
  const stop = whileVisible((resumed) => {
    let alive = true;
    const active = () => alive && !page?.hidden;
    let unlisten: (() => void) | undefined;
    ready = listen((value) => {
      if (active()) publish(value);
    })
      .then(
        (fn) => {
          if (!alive) return fn();
          unlisten = fn;
          if (active()) replay(resumed, active);
        },
        (err: unknown) => {
          onError(err);
          // Keep the cache readable even when the native event bus is unavailable.
          if (active()) replay(resumed, active);
        },
      )
      .catch(onError);
    return () => {
      alive = false;
      // Tauri types this as void, but its implementation also returns a promise.
      if (unlisten) void Promise.resolve(unlisten()).catch(onError);
    };
  }, page);
  return { ready, stop };
}
