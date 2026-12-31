import { useEffect, useRef } from "react";

/**
 * 只在确有内容被裁切的一侧打渐隐：写 data-fade=top|bottom|both，不触发 React 重渲染。
 * 滚动容器带 key 重建时传入同一个 key，让监听跟着换到新元素。
 */
export function useScrollFade<T extends HTMLElement>(resetKey?: string) {
  const ref = useRef<T>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: resetKey 变化意味着元素已重建，需要重新绑定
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
    // 只关心增删节点；遥测文字（characterData）与属性变化不改变滚动高度，避免每秒无谓重算。
    const mo = new MutationObserver(schedule);
    mo.observe(el, { childList: true, subtree: true });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      el.removeEventListener("scroll", schedule);
      ro?.disconnect();
      mo.disconnect();
    };
  }, [resetKey]);
  return ref;
}
