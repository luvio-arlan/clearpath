export const OPTION_HEIGHT = 32;
const OVERSCAN = 5;

export interface SelectRow {
  key: string;
  optionIndex: number;
  disabled: boolean;
}

interface SearchOption {
  value: string;
  text?: string;
  label?: unknown;
  hint?: unknown;
  disabled?: boolean;
}

export function optionRows(options: readonly SearchOption[], clear: boolean, query: string): SelectRow[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const rows: SelectRow[] = clear && !terms.length ? [{ key: "clear", optionIndex: -1, disabled: false }] : [];
  const seen = new Map<string, number>();
  options.forEach((o, index) => {
    const position = seen.get(o.value) ?? 0;
    seen.set(o.value, position + 1);
    if (terms.length) {
      const value = o.value.toLowerCase();
      for (const term of terms) {
        if (value.includes(term)) continue;
        if (typeof o.text === "string" && o.text.toLowerCase().includes(term)) continue;
        if (typeof o.label === "string" && o.label.toLowerCase().includes(term)) continue;
        if (typeof o.hint === "string" && o.hint.toLowerCase().includes(term)) continue;
        return;
      }
    }
    rows.push({ key: `${position}:${o.value}`, optionIndex: index, disabled: !!o.disabled });
  });
  return rows;
}

export function nextEnabled(rows: readonly SelectRow[], from: number, direction: 1 | -1): number {
  const start = from < 0 && direction < 0 ? rows.length : from;
  for (let step = 1; step <= rows.length; step++) {
    const index = (start + direction * step + rows.length) % rows.length;
    if (!rows[index]?.disabled) return index;
  }
  return -1;
}

export function resolveActive(rows: readonly SelectRow[], key: string | null, selectedIndex: number): number {
  if (key !== null) {
    const current = rows.findIndex((row) => row.key === key && !row.disabled);
    if (current >= 0) return current;
  }
  if (selectedIndex >= 0) {
    const selected = rows.findIndex((row) => row.optionIndex === selectedIndex && !row.disabled);
    if (selected >= 0) return selected;
  }
  return nextEnabled(rows, -1, 1);
}

/** Keep aria-activedescendant mounted even when the pointer scrolls away from the active row. */
export function menuIndices(count: number, top: number, height: number, active: number): number[] {
  const visible = Math.ceil(height / OPTION_HEIGHT);
  const first = Math.max(0, Math.min(Math.floor(top / OPTION_HEIGHT), count - visible));
  const start = Math.max(0, first - OVERSCAN);
  const end = Math.min(count, first + visible + OVERSCAN + 1);
  const indices = Array.from({ length: end - start }, (_, i) => i + start);
  if (active >= 0 && active < start) indices.unshift(active);
  if (active >= end && active < count) indices.push(active);
  return indices;
}
