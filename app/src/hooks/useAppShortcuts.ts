import { useEffect } from "react";
import { hasOpenOverlay, resolveAppShortcut } from "../lib/shortcuts";
import type { NavKey } from "../lib/workspace";

interface AppShortcutOptions {
  /** 当前工作区可见页面，顺序与侧栏一致，用于 ⌘1…⌘9。 */
  pages: ReadonlyArray<NavKey>;
  onNavigate: (page: NavKey) => void;
  onOpenPalette: () => void;
  onOpenSettings: () => void;
  onToggleWorkspace: () => void;
  onShowHelp: () => void;
}

/** 主窗口应用级快捷键：只在没有模态/菜单打开时生效，组合键不依赖输入焦点。 */
export function useAppShortcuts({ pages, onNavigate, onOpenPalette, onOpenSettings, onToggleWorkspace, onShowHelp }: AppShortcutOptions) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const action = resolveAppShortcut(e, pages, hasOpenOverlay(document));
      if (!action) return;
      e.preventDefault();
      if (action.kind === "palette") onOpenPalette();
      else if (action.kind === "settings") onOpenSettings();
      else if (action.kind === "workspace") onToggleWorkspace();
      else if (action.kind === "help") onShowHelp();
      else onNavigate(action.page as NavKey);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onNavigate, onOpenPalette, onOpenSettings, onShowHelp, onToggleWorkspace, pages]);
}
