import type { EnginePhase } from "../types/engine.ts";

const PROXY_PAGES = {
  proxy: "overview",
  profiles: "subs",
  rules: "rules",
  activity: "activity",
  config: "config",
  compose: "compose",
} as const;

export type ProxyView = (typeof PROXY_PAGES)[keyof typeof PROXY_PAGES];
export const HOST_PAGES = ["overview", "network", "users", "audit", "ipcare"] as const;
export type NavKey = keyof typeof PROXY_PAGES | (typeof HOST_PAGES)[number] | "wifi" | "shield" | "settings";
export type WorkspaceMode = "proxy" | "vps";

export const MODES = [
  { id: "proxy", label: "订阅管理", title: "本机代理、订阅管理、分流规则、连接日志与本机诊断" },
  { id: "vps", label: "VPS 管理", title: "自有 VPS 节点监控、订阅分发、链路测速、IP 养护与内核体检" },
] as const;
export const MODE_KEY = "clearpath-workspace";
export const HOST_ONLY = new Set<NavKey>(HOST_PAGES);
const PROXY_VIEW = new Map<string, ProxyView>(Object.entries(PROXY_PAGES));

function normalizeWorkspace(preference: string | null): WorkspaceMode {
  return preference === "vps" || preference === "pro" ? "vps" : "proxy";
}

export function isPage(key: string | null): key is NavKey {
  return !!key && (PROXY_VIEW.has(key) || ["wifi", "shield", "settings", ...HOST_PAGES].includes(key));
}

export function proxyPage(key: NavKey): ProxyView | null {
  return PROXY_VIEW.get(key) ?? null;
}

/** 首次读取引擎期间的占位页和已断开的概览不展示遥测。切换中、读取失败时仍接收更新。 */
export function observesProxySnapshot(view: ProxyView, profileCount: number, settled: EnginePhase | "loading" | null): boolean {
  if (view === "subs") return profileCount > 0;
  if (view !== "overview") return view === "compose";
  if (settled === "loading") return profileCount > 0;
  return !settled || !["stopped", "notInstalled", "needsUpdate", "failed"].includes(settled);
}

export function switchWorkspace(mode: WorkspaceMode, page: NavKey): NavKey {
  if (page === "settings") return page;
  if (mode === "vps") return HOST_ONLY.has(page) ? page : "overview";
  return HOST_ONLY.has(page) ? "proxy" : page;
}

export function workspaceFor(page: NavKey, preference: string | null): WorkspaceMode {
  if (HOST_ONLY.has(page)) return "vps";
  if (page === "settings") return normalizeWorkspace(preference);
  return "proxy";
}

export function discardsProxyDraft(dirty: boolean, next: NavKey): boolean {
  return dirty && proxyPage(next) === null;
}
