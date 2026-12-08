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

const GAP_PX = 9;
const MARGIN_PX = 10;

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
