import { useEffect, useRef } from "react";

/** 只在确有内容被裁切的一侧打渐隐：写 data-fade=top|bottom|both，不触发 React 重渲染。 */
export function useScrollFade<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const top = el.scrollTop > 1;
      const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
      const next = top && bottom ? "both" : top ? "top" : bottom ? "bottom" : "";
      if ((el.dataset["fade"] ?? "") !== next) {
        if (next) el.dataset["fade"] = next;
        else delete el.dataset["fade"];
      }
    };
    const schedule = () => {
      if (!raf) raf = window.requestAnimationFrame(update);
    };
    update();
    el.addEventListener("scroll", schedule, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    ro?.observe(el);
    const mo = new MutationObserver(schedule);
    mo.observe(el, { childList: true, subtree: true });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      el.removeEventListener("scroll", schedule);
      ro?.disconnect();
      mo.disconnect();
    };
  }, []);
  return ref;
}
