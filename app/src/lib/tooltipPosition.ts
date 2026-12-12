export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TooltipLayout {
  left: number;
  top: number;
  placement: "top" | "bottom";
}

export function overflowTip(el: Pick<HTMLElement, "scrollWidth" | "clientWidth" | "textContent">) {
  return el.clientWidth > 0 && el.scrollWidth > el.clientWidth ? el.textContent?.trim() ?? "" : "";
}

const GAP_PX = 9;
const MARGIN_PX = 10;
const COMPACT_W = 320;
const COMPACT_H = 44;
const CURSOR_PAD = 10;

/** 整行/整卡这类大元素挂 title 时，浮层贴着鼠标而不是贴元素外沿，否则会盖到相邻行上。 */
export function tooltipAnchor(rect: RectLike, pointer: { x: number; y: number } | null): RectLike {
  if (!pointer || (rect.width <= COMPACT_W && rect.height <= COMPACT_H)) return rect;
  const inside =
    pointer.x >= rect.left && pointer.x <= rect.left + rect.width && pointer.y >= rect.top && pointer.y <= rect.top + rect.height;
  return inside ? { left: pointer.x, top: pointer.y - CURSOR_PAD, width: 0, height: CURSOR_PAD * 2 } : rect;
}

export function computeTooltipLayout(
  anchor: RectLike,
  tipWidth: number,
  tipHeight: number,
  viewportWidth: number,
  viewportHeight: number,
): TooltipLayout {
  const maxLeft = Math.max(MARGIN_PX, viewportWidth - tipWidth - MARGIN_PX);
  const centeredLeft = anchor.left + anchor.width / 2 - tipWidth / 2;
  const left = Math.round(Math.max(MARGIN_PX, Math.min(maxLeft, centeredLeft)));

  const aboveTop = anchor.top - tipHeight - GAP_PX;
  const belowTop = anchor.top + anchor.height + GAP_PX;
  const fitsAbove = aboveTop >= MARGIN_PX;
  const fitsBelow = belowTop + tipHeight <= viewportHeight - MARGIN_PX;

  if (fitsAbove || !fitsBelow) {
    const clampedTop = Math.max(MARGIN_PX, Math.min(viewportHeight - tipHeight - MARGIN_PX, aboveTop));
    return { left, top: Math.round(clampedTop), placement: "top" };
  }
  return { left, top: Math.round(belowTop), placement: "bottom" };
}
