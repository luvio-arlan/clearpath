import { useEffect, useRef } from "react";

/** 隐藏时撤销定时器。恢复后只补一次错过的轮询，并从该次重新计时。 */
export function useVisibleInterval(fn: () => void, ms: number | null) {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    if (ms == null) return;
    let last = Date.now();
    let timer: number | undefined;
    const tick = () => {
      if (document.hidden) return;
      last = Date.now();
      timer = window.setTimeout(tick, ms);
      fnRef.current();
    };
    const schedule = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const elapsed = Date.now() - last;
      if (elapsed < 0 || elapsed >= ms) tick();
      else timer = window.setTimeout(tick, ms - elapsed);
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [ms]);
}
