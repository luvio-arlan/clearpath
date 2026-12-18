import { cleanLabel, flagToCc } from "./display.ts";

/** 按名称、地区代码、主机地址或出口标签模糊筛选 VPS 列表。 */
export function filterNodes<T extends { id: string; city: string; name: string; host: string; flag: string }>(
  items: readonly T[],
  rawQuery: string,
  exitTags?: Record<string, string>,
): T[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return items.slice();
  return items.filter((n) =>
    [cleanLabel(n.city) || n.city, cleanLabel(n.name) || n.name, n.host, flagToCc(n.flag) ?? "", exitTags?.[n.id] ?? ""].some((s) =>
      s.toLowerCase().includes(q),
    ),
  );
}
