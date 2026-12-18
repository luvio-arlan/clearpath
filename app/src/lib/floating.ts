interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface FloatingPlacement {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  side: "top" | "bottom" | "right";
}

const GAP = 6;
const SIDE_GAP = 10;
const MARGIN = 8;

/** 纯几何：下方放得下就朝下，否则选空间更大的一侧；横向夹在视口内。 */
export function placeFloating(
  anchor: Rect,
  viewport: { width: number; height: number },
  opts: { minWidth?: number; maxHeight?: number; contentHeight?: number } = {},
): FloatingPlacement {
  const maxHeight = opts.maxHeight ?? 320;
  const want = Math.min(opts.contentHeight ?? maxHeight, maxHeight);
  const below = viewport.height - (anchor.top + anchor.height) - GAP - MARGIN;
  const above = anchor.top - GAP - MARGIN;
  const side: FloatingPlacement["side"] = below >= want || below >= above ? "bottom" : "top";
  const room = Math.max(0, side === "bottom" ? below : above);
  const height = Math.max(0, Math.min(maxHeight, room));
  const width = Math.min(Math.max(anchor.width, opts.minWidth ?? 0), viewport.width - MARGIN * 2);
  const left = Math.round(Math.min(Math.max(anchor.left, MARGIN), viewport.width - MARGIN - width));
  const top = Math.round(side === "bottom" ? anchor.top + anchor.height + GAP : anchor.top - GAP - Math.min(want, height));
  return { top, left, width: Math.round(width), maxHeight: Math.round(height), side };
}

/** 侧栏弹出几何：优先贴靠锚点右侧展开（不遮挡侧栏导航且借用整窗高度），右侧放不下时回退上下定位。 */
export function placeSideFloating(
  anchor: Rect,
  viewport: { width: number; height: number },
  opts: { minWidth?: number; maxHeight?: number; contentHeight?: number } = {},
): FloatingPlacement {
  const width = Math.min(Math.max(anchor.width, opts.minWidth ?? 0), viewport.width - MARGIN * 2);
  const rightLeft = anchor.left + anchor.width + SIDE_GAP;
  if (rightLeft + width + MARGIN > viewport.width) {
    return placeFloating(anchor, viewport, opts);
  }
  const maxHeight = Math.max(0, Math.min(opts.maxHeight ?? 460, viewport.height - MARGIN * 2));
  const want = Math.min(opts.contentHeight ?? maxHeight, maxHeight);
  const idealTop = anchor.top - 8;
  const top = Math.round(Math.min(Math.max(idealTop, MARGIN), Math.max(MARGIN, viewport.height - MARGIN - want)));
  return { top, left: Math.round(rightLeft), width: Math.round(width), maxHeight: Math.round(maxHeight), side: "right" };
}
