export interface VerticalSpan {
  top: number;
  bottom: number;
}

export function moveItem<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= items.length || toIndex >= items.length) {
    return items.slice();
  }
  const next = items.slice();
  next.splice(toIndex, 0, ...next.splice(fromIndex, 1));
  return next;
}

export function reorderNodesByIds<T extends { id: string }>(items: readonly T[], orderedIds: readonly string[]): T[] {
  const byId = new Map<string, T>();
  for (const item of items) {
    byId.set(item.id, item);
  }
  const reordered: T[] = [];
  for (const id of orderedIds) {
    const found = byId.get(id);
    if (found) {
      reordered.push(found);
      byId.delete(id);
    }
  }
  for (const item of items) {
    if (byId.has(item.id)) {
      reordered.push(item);
    }
  }
  return reordered;
}

export interface DragBounds {
  stepY: number;
  minDeltaY: number;
  maxDeltaY: number;
  originCenter: number;
}

/** 拖动的位移步长（相邻行间距，单行时取自身高度 + 4）与上下夹紧范围。 */
export function dragBounds(spans: readonly VerticalSpan[], originIndex: number): DragBounds | null {
  const origin = spans[originIndex];
  const first = spans[0];
  const last = spans[spans.length - 1];
  if (!origin || !first || !last) return null;
  const next = spans[originIndex + 1];
  const prev = originIndex > 0 ? spans[originIndex - 1] : undefined;
  const stepY = next ? next.top - origin.top : prev ? origin.top - prev.top : origin.bottom - origin.top + 4;
  return {
    stepY,
    minDeltaY: first.top - origin.top - 4,
    maxDeltaY: last.bottom - origin.bottom + 4,
    originCenter: (origin.top + origin.bottom) / 2,
  };
}

const centerOf = (span: VerticalSpan | undefined) => (span ? (span.top + span.bottom) / 2 : Number.NaN);

export function resolveDropIndex(dragCenterY: number, spans: readonly VerticalSpan[], fromIndex: number): number {
  const originCenter = centerOf(spans[fromIndex]);
  if (Number.isNaN(originCenter)) {
    return fromIndex;
  }
  if (dragCenterY > originCenter) {
    let target = fromIndex;
    for (let i = fromIndex + 1; i < spans.length; i += 1) {
      if (dragCenterY > centerOf(spans[i])) {
        target = i;
      } else {
        break;
      }
    }
    return target;
  }
  if (dragCenterY < originCenter) {
    let target = fromIndex;
    for (let i = fromIndex - 1; i >= 0; i -= 1) {
      if (dragCenterY < centerOf(spans[i])) {
        target = i;
      } else {
        break;
      }
    }
    return target;
  }
  return fromIndex;
}

const MAX_NODE_NAME_CHARS = 64;

export function normalizeNodeName(raw: string): string {
  let out = "";
  let count = 0;
  for (const ch of raw.trim()) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += ch;
    if (++count >= MAX_NODE_NAME_CHARS) break;
  }
  return out.trim();
}

export function renameNodeInList<T extends { id: string; name: string; city: string }>(items: readonly T[], nodeId: string, rawName: string): T[] {
  const next = normalizeNodeName(rawName);
  if (!next) return items.slice();
  return items.map((item) => (item.id === nodeId ? { ...item, city: next, name: next } : item));
}
