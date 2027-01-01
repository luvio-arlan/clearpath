/** 主窗口内的应用级快捷键（全局热键由后端 shortcuts.rs 注册，清单见设置页）。 */
export interface ShortcutHint {
  keys: string[];
  label: string;
}

export const APP_SHORTCUTS: ReadonlyArray<ShortcutHint> = [
  { keys: ["⌘", "K"], label: "打开命令面板，搜索页面与操作" },
  { keys: ["⌘", "F"], label: "在连接与日志中搜索" },
  { keys: ["⌘", "1…9"], label: "按侧栏顺序切换到第 N 个页面" },
  { keys: ["⌘", ","], label: "打开系统设置" },
  { keys: ["⌘", "\\"], label: "切换订阅管理 / VPS 管理工作区" },
  { keys: ["?"], label: "显示本快捷键表" },
  { keys: ["Esc"], label: "关闭当前弹窗、浮层或取消选择" },
];

/** 焦点在可输入元素上时，字母快捷键（如 ?）不应抢走按键。 */
export function isTypingTarget(el: EventTarget | null): boolean {
  if (!el || typeof el !== "object") return false;
  const node = el as { tagName?: unknown; isContentEditable?: unknown; getAttribute?: (name: string) => string | null };
  const tag = typeof node.tagName === "string" ? node.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (node.isContentEditable === true) return true;
  if (typeof node.getAttribute === "function" && node.getAttribute("role") === "textbox") return true;
  return false;
}

/** ⌘1…⌘9 映射到当前工作区可见页面的下标；越界返回 null。 */
export function pageAtIndex(index: number, pages: readonly string[]): string | null {
  if (!Number.isInteger(index) || index < 0 || index >= pages.length) return null;
  return pages[index] ?? null;
}

/** 解析数字主键（含小键盘）为 0 起的下标；非 1–9 返回 null。 */
export function digitIndex(key: string): number | null {
  if (key.length !== 1) return null;
  const code = key.charCodeAt(0);
  return code >= 49 && code <= 57 ? code - 49 : null;
}

/** 交互从挂载开始，到 inert 结束。动画用的 data-state 会比键盘事件晚一帧。 */
export function hasOpenPopover(root: Pick<Document, "querySelector">): boolean {
  return root.querySelector(".float-motion:not([inert])") !== null;
}

/** 是否有模态 / 菜单浮层正打开：此时不响应应用级快捷键，避免把按键送到被遮住的页面。 */
export function hasOpenOverlay(root: Pick<Document, "querySelector">): boolean {
  return root.querySelector('[role="dialog"][aria-modal="true"]:not([inert])') !== null || hasOpenPopover(root);
}

export type AppShortcutAction = { kind: "palette" } | { kind: "settings" } | { kind: "workspace" } | { kind: "page"; page: string } | { kind: "help" };

interface KeyLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  defaultPrevented?: boolean;
  target?: EventTarget | null;
}

/** WebKit 在选词结束的按键上可能只留下 229，不能把它当作确认或取消操作。 */
export function isImeKey(event: Pick<KeyLike, "isComposing" | "keyCode">): boolean {
  return event.isComposing === true || event.keyCode === 229;
}

function modAction(key: string, pages: readonly string[]): AppShortcutAction | null {
  const lower = key.toLowerCase();
  if (lower === "k") return { kind: "palette" };
  if (key === ",") return { kind: "settings" };
  if (key === "\\") return { kind: "workspace" };
  const index = digitIndex(key);
  const page = index == null ? null : pageAtIndex(index, pages);
  return page ? { kind: "page", page } : null;
}

/** 纯函数按键分发：返回动作或 null；模态 / 输入框 / 输入法组合期间的边界都在这里判定。 */
export function resolveAppShortcut(e: KeyLike, pages: readonly string[], overlayOpen: boolean): AppShortcutAction | null {
  if (e.defaultPrevented || isImeKey(e) || e.altKey || overlayOpen || isTypingTarget(e.target ?? null)) return null;
  if (e.metaKey || e.ctrlKey) return e.shiftKey ? null : modAction(e.key, pages);
  return e.key === "?" ? { kind: "help" } : null;
}
