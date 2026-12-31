import type React from "react";
import { useLayoutEffect, useRef } from "react";
import { hasOpenPopover, isImeKey } from "../lib/shortcuts";

const dialogStack: HTMLElement[] = [];

/** 模态内可聚焦元素：排除禁用、负 tabIndex、隐藏与 inert 子树。 */
function focusableWithin(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [tabindex]")).filter(
    (el) => !el.matches(":disabled") && el.tabIndex >= 0 && el.getClientRects().length > 0 && !el.closest("[inert]"),
  );
}

function cycleDialogFocus(e: KeyboardEvent, items: HTMLElement[], panel: HTMLElement) {
  const index = items.indexOf(document.activeElement instanceof HTMLElement ? document.activeElement : panel);
  if (index === -1) {
    e.preventDefault();
    (items[e.shiftKey ? items.length - 1 : 0] ?? panel).focus();
    return;
  }
  if (e.shiftKey ? index === 0 : index === items.length - 1) {
    e.preventDefault();
    (items[e.shiftKey ? items.length - 1 : 0] ?? panel).focus();
  }
}

interface ModalFocusOptions {
  /** 逻辑打开状态（不跟随动画阶段），关闭时归还焦点。 */
  active: boolean;
  panelRef: React.RefObject<HTMLElement | null>;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  /** 原触发器已卸载时的归焦目标。 */
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  onEscape?: () => void;
  /** 打开中的下拉或浮层先消费 Esc 时，不让模态一并关闭。 */
  respectOpenPopover?: boolean;
  /** 初始焦点：指定元素 → data-initial-focus → 首个可聚焦元素 → 面板本身。 */
  autoFocus?: boolean;
}

/**
 * 弹窗、更新视图和托盘线路面板的焦点约定：
 * 打开时记录原焦点并把键盘限制在面板内；Tab / Shift+Tab 循环；Esc 只关闭最上层；关闭后归还焦点。
 */
export function useModalFocus({
  active,
  panelRef,
  initialFocusRef,
  returnFocusRef,
  onEscape,
  respectOpenPopover = true,
  autoFocus = true,
}: ModalFocusOptions): void {
  const initial = useRef(initialFocusRef);
  initial.current = initialFocusRef;
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  const returnFocusRefRef = useRef(returnFocusRef);
  returnFocusRefRef.current = returnFocusRef;

  useLayoutEffect(() => {
    if (!active) return;
    const panel = panelRef.current;
    if (!panel) return;
    dialogStack.push(panel);
    const previous = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    if (autoFocus) {
      const items = focusableWithin(panel);
      const preferred = initial.current?.current;
      const target =
        preferred && panel.contains(preferred) && !preferred.matches(":disabled") && preferred.getClientRects().length > 0
          ? preferred
          : (items.find((el) => el.hasAttribute("data-initial-focus")) ?? items[0] ?? panel);
      target.focus({ preventScroll: true });
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeKey(e) || dialogStack[dialogStack.length - 1] !== panel) return;
      if (e.key === "Escape") {
        if (!onEscapeRef.current) return;
        if (respectOpenPopover && hasOpenPopover(document)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        onEscapeRef.current();
      }
      if (e.key === "Tab") cycleDialogFocus(e, focusableWithin(panel), panel);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      const index = dialogStack.lastIndexOf(panel);
      if (index < 0) return;
      dialogStack.splice(index, 1);
      if (index !== dialogStack.length) return;
      const fallback = returnFocusRefRef.current?.current;
      if (previous?.isConnected) previous.focus({ preventScroll: true });
      else if (fallback?.isConnected) fallback.focus({ preventScroll: true });
    };
  }, [active, panelRef, respectOpenPopover, autoFocus]);
}
