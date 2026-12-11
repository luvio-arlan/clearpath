export interface VerticalSpan {
  top: number;
  bottom: number;
}

export function moveItem<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length
  ) {
    return items.slice();
  }
  const next = items.slice();
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function reorderNodesByIds<T extends { id: string }>(
  items: readonly T[],
  orderedIds: readonly string[]
): T[] {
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

export function resolveDropIndex(
  dragCenterY: number,
  spans: readonly VerticalSpan[],
  fromIndex: number
): number {
  if (spans.length === 0 || fromIndex < 0 || fromIndex >= spans.length) {
    return fromIndex;
  }
  const originCenter = (spans[fromIndex].top + spans[fromIndex].bottom) / 2;
  if (dragCenterY > originCenter) {
    let target = fromIndex;
    for (let i = fromIndex + 1; i < spans.length; i += 1) {
      if (dragCenterY > (spans[i].top + spans[i].bottom) / 2) {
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
      if (dragCenterY < (spans[i].top + spans[i].bottom) / 2) {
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

export function renameNodeInList<T extends { id: string; name: string; city: string }>(
  items: readonly T[],
  nodeId: string,
  rawName: string
): T[] {
  const next = normalizeNodeName(rawName);
  if (!next) return items.slice();
  return items.map((item) => (item.id === nodeId ? { ...item, city: next, name: next } : item));
}
