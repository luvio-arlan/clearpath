import { useLayoutEffect, useState } from "react";
import { placeFloating, placeSideFloating, type FloatingPlacement } from "../lib/floating";

/** 浮层贴靠锚点：打开期间随滚动 / 缩放重算，空间不足时自动翻到上方或回退上下定位。 */
export function useAnchoredPosition(
  anchor: HTMLElement | null,
  open: boolean,
  opts: { minWidth?: number; maxHeight?: number; contentHeight?: number; placement?: "vertical" | "right" } = {},
): FloatingPlacement | null {
  const [place, setPlace] = useState<FloatingPlacement | null>(null);
  const { minWidth = 0, maxHeight = 320, contentHeight = maxHeight, placement = "vertical" } = opts;

  useLayoutEffect(() => {
    if (!open || !anchor) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const r = anchor.getBoundingClientRect();
      const layout = placement === "right" ? placeSideFloating : placeFloating;
      const next = layout(
        { top: r.top, left: r.left, width: r.width, height: r.height },
        { width: window.innerWidth, height: window.innerHeight },
        { minWidth, maxHeight, contentHeight },
      );
      setPlace((prev) =>
        prev && prev.top === next.top && prev.left === next.left && prev.width === next.width && prev.maxHeight === next.maxHeight && prev.side === next.side
          ? prev
          : next,
      );
    };
    const schedule = () => {
      if (!raf) raf = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
    };
  }, [anchor, open, minWidth, maxHeight, contentHeight, placement]);

  return open ? place : null;
}
