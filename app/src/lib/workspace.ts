export const PROXY_PAGES = {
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
export type WorkspaceMode = "daily" | "pro";

export const MODES = [
  { id: "daily", label: "日常", title: "连接、切换线路和管理订阅" },
  { id: "pro", label: "专业", title: "显示分流规则、连接日志、VPS 和诊断工具" },
] as const;
export const MODE_KEY = "clearpath-workspace";
const COMMON: readonly NavKey[] = ["proxy", "profiles", "settings"];
export const HOST_ONLY = new Set<NavKey>(HOST_PAGES);

export function isPage(key: string | null): key is NavKey {
  return !!key && (Object.prototype.hasOwnProperty.call(PROXY_PAGES, key) || ["wifi", "shield", "settings", ...HOST_PAGES].includes(key));
}

export function proxyPage(key: NavKey): ProxyView | null {
  return Object.prototype.hasOwnProperty.call(PROXY_PAGES, key) ? PROXY_PAGES[key as keyof typeof PROXY_PAGES] : null;
}

export function switchWorkspace(mode: WorkspaceMode, page: NavKey): NavKey {
  return mode === "daily" && !COMMON.includes(page) ? "proxy" : page;
}

export function workspaceFor(page: NavKey, preference: string | null): WorkspaceMode {
  return preference === "pro" || !COMMON.includes(page) ? "pro" : "daily";
}

export function discardsProxyDraft(dirty: boolean, next: NavKey): boolean {
  return dirty && proxyPage(next) === null;
}
