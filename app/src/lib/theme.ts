export type ThemeId = "titanium" | "obsidian";

const STORAGE_KEY = "nisp-theme";

export function normalizeTheme(value: string | null | undefined): ThemeId {
  return value === "obsidian" ? "obsidian" : "titanium";
}

export function readCachedTheme(search = window.location.search): ThemeId {
  const override = new URLSearchParams(search).get("theme");
  if (override === "obsidian" || override === "titanium") return override;
  try {
    return normalizeTheme(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return "titanium";
  }
}

export function applyTheme(theme: ThemeId): void {
  document.documentElement.setAttribute("data-theme", theme);
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    return;
  }
}
