import { useEffect, useRef } from "react";

/** 窗口隐藏（收进状态栏）时暂停轮询，重新可见时若错过节拍立即补一次，避免后台空转 IPC。 */
export function useVisibleInterval(fn: () => void, ms: number | null) {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    if (ms == null) return;
    let last = Date.now();
    const tick = () => {
      if (document.visibilityState === "hidden") return;
      last = Date.now();
      fnRef.current();
    };
    const id = window.setInterval(tick, ms);
    const onVisible = () => {
      const elapsed = Date.now() - last;
      if (document.visibilityState === "visible" && (elapsed < 0 || elapsed >= ms)) tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ms]);
}
