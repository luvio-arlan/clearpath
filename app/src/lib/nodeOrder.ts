export interface VerticalSpan {
  top: number;
  bottom: number;
}

/** Moves the element at `fromIndex` to `toIndex`, returning a new array. */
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

/** Reorders items by `orderedIds`, deduplicating ids and preserving omitted items in order. */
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

/** Computes the target slot index from the dragged item's center against pre-drag spans. */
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
