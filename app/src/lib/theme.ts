export type ThemeId = "titanium" | "obsidian";

export const DEFAULT_GLASS_TRANSPARENCY = 52;
export const MAX_GLASS_TRANSPARENCY = 85;

const THEME_STORAGE_KEY = "nisp-theme";
const GLASS_STORAGE_KEY = "nisp-glass";

export function normalizeTheme(value: string | null | undefined): ThemeId {
  return value === "obsidian" ? "obsidian" : "titanium";
}

export function normalizeGlassTransparency(value: number | string | null | undefined): number {
  const num = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(num)) return DEFAULT_GLASS_TRANSPARENCY;
  return Math.max(0, Math.min(MAX_GLASS_TRANSPARENCY, Math.round(num)));
}

export function glassTransparencyToFactor(value: number): number {
  return normalizeGlassTransparency(value) / MAX_GLASS_TRANSPARENCY;
}

export function describeGlassTier(value: number): string {
  const v = normalizeGlassTransparency(value);
  if (v <= 15) return "实体磨砂";
  if (v <= 40) return "柔和雾面";
  if (v < 65) return "液态均衡";
  return "晶莹通透";
}

export function readCachedTheme(search = window.location.search): ThemeId {
  const override = new URLSearchParams(search).get("theme");
  if (override === "obsidian" || override === "titanium") return override;
  try {
    return normalizeTheme(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return "titanium";
  }
}

export function readCachedGlassTransparency(search = window.location.search): number {
  const override = new URLSearchParams(search).get("glass");
  if (override !== null && override.trim() !== "") return normalizeGlassTransparency(override);
  try {
    const raw = window.localStorage.getItem(GLASS_STORAGE_KEY);
    return raw !== null ? normalizeGlassTransparency(raw) : DEFAULT_GLASS_TRANSPARENCY;
  } catch {
    return DEFAULT_GLASS_TRANSPARENCY;
  }
}

export function applyTheme(theme: ThemeId): void {
  document.documentElement.setAttribute("data-theme", theme);
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    return;
  }
}

export function applyGlassTransparency(value: number, persist = true): void {
  const clamped = normalizeGlassTransparency(value);
  const factor = clamped / MAX_GLASS_TRANSPARENCY;
  const root = document.documentElement;
  root.style.setProperty("--glass-t", factor.toFixed(4));
  root.style.setProperty("--glass-pct", `${clamped}%`);
  root.setAttribute("data-glass-mode", clamped >= 60 ? "clear" : clamped <= 15 ? "solid" : "regular");
  if (!persist) return;
  try {
    window.localStorage.setItem(GLASS_STORAGE_KEY, String(clamped));
  } catch {
    return;
  }
}

export function applyAppearance(theme: ThemeId, glassTransparency: number): void {
  applyTheme(theme);
  applyGlassTransparency(glassTransparency, true);
}
