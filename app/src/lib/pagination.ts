const PAGE_SIZE = 100;

export function pageForIndex(index: number): number {
  return Math.max(0, Math.floor(index / PAGE_SIZE));
}

export function pageRange(count: number, requested: number) {
  const last = pageForIndex(count - 1);
  const page = Math.max(0, Math.min(requested, last));
  const start = page * PAGE_SIZE;
  return { page, last, start, end: Math.min(count, start + PAGE_SIZE) };
}
