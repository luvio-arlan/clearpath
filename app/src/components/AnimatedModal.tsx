import type React from "react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, X } from "lucide-react";
import { prefersReducedMotion, subscribeReducedMotion } from "../lib/motion";

type PresencePhase = "closed" | "entering" | "entered" | "exiting";

export function useAnimatedPresence(
  open: boolean,
  exitDurationMs = 150,
): {
  mounted: boolean;
  phase: PresencePhase;
} {
  const [phase, setPhase] = useState<PresencePhase>(open ? "entering" : "closed");
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotion());

  useEffect(() => subscribeReducedMotion(setReduced), []);

  useLayoutEffect(() => {
    if (reduced) {
      setPhase(open ? "entered" : "closed");
      return;
    }
    if (!open) {
      setPhase((prev) => (prev === "closed" ? prev : "exiting"));
      const timeout = window.setTimeout(() => setPhase("closed"), exitDurationMs);
      return () => window.clearTimeout(timeout);
    }
    setPhase("entering");
    let second = 0;
    const entered = () => setPhase("entered");
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(entered);
    });
    // A backgrounded WebView can suspend animation frames during the opening transition.
    const fallback = window.setTimeout(entered, 150);
    return () => {
      window.cancelAnimationFrame(first);
      window.cancelAnimationFrame(second);
      window.clearTimeout(fallback);
    };
  }, [open, exitDurationMs, reduced]);

  return { mounted: reduced ? open : open || phase !== "closed", phase: reduced ? (open ? "entered" : "closed") : phase };
}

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
 * 模态焦点约定（AnimatedModal 与 AppUpdateView 共用）：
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
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  const returnFocusRefRef = useRef(returnFocusRef);
  returnFocusRefRef.current = returnFocusRef;

  useLayoutEffect(() => {
    if (!active) return;
    const panel = panelRef.current;
    if (!panel) return;
    const previous = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    if (autoFocus) {
      const items = focusableWithin(panel);
      const preferred = initialFocusRef?.current;
      const target =
        preferred && panel.contains(preferred) && !preferred.matches(":disabled") && preferred.getClientRects().length > 0
          ? preferred
          : (items.find((el) => el.hasAttribute("data-initial-focus")) ?? items[0] ?? panel);
      target.focus({ preventScroll: true });
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        if (!onEscapeRef.current) return;
        if (respectOpenPopover && document.querySelector('.float-motion[data-state="open"]')) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        onEscapeRef.current();
      }
      if (e.key === "Tab") cycleDialogFocus(e, focusableWithin(panel), panel);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      const fallback = returnFocusRefRef.current?.current;
      if (previous?.isConnected) previous.focus({ preventScroll: true });
      else if (fallback?.isConnected) fallback.focus({ preventScroll: true });
    };
  }, [active, panelRef, initialFocusRef, respectOpenPopover, autoFocus]);
}

interface AnimatedModalProps {
  open: boolean;
  onClose: () => void;
  panelClassName?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  children: React.ReactNode;
}

export const AnimatedModal: React.FC<AnimatedModalProps> = ({
  open,
  onClose,
  panelClassName = "max-w-md",
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  initialFocusRef,
  returnFocusRef,
  children,
}) => {
  const { mounted, phase } = useAnimatedPresence(open, 150);
  const panelRef = useRef<HTMLDivElement>(null);
  useModalFocus({
    active: open,
    panelRef,
    initialFocusRef,
    returnFocusRef,
    onEscape: onClose,
  });

  if (!mounted) return null;

  const isVisible = phase === "entered";

  return createPortal(
    // biome-ignore lint/a11y/useKeyWithClickEvents: 点遮罩关闭只是鼠标捷径，键盘用 Esc 关闭
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
      inert={!open}
      data-state={isVisible ? "open" : "closed"}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 只阻止点击冒泡到 React 父组件，本身不是交互 */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: 只阻止点击冒泡到 React 父组件，本身不是交互 */}
      <div
        ref={panelRef}
        tabIndex={-1}
        data-state={isVisible ? "open" : "closed"}
        onClick={(e) => e.stopPropagation()}
        className={`modal-panel glass-card relative max-h-[calc(100dvh-32px)] w-full overflow-y-auto overscroll-contain rounded-2xl border border-hairline p-5 ${panelClassName}`}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
};

interface ConfirmModalProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  open,
  title,
  message,
  confirmLabel = "确认",
  cancelLabel = "取消",
  danger = false,
  onConfirm,
  onClose,
}) => {
  const [cached, setCached] = useState({ title, message });
  const titleId = useId();
  const messageId = useId();

  useEffect(() => {
    if (open) {
      setCached({ title, message });
    }
  }, [open, title, message]);

  return (
    <AnimatedModal open={open} onClose={onClose} aria-labelledby={titleId} aria-describedby={messageId} panelClassName="max-w-sm">
      <div className="mb-2 flex items-start justify-between gap-3">
        <div id={titleId} className="flex min-w-0 items-center gap-2 text-[14px] font-semibold leading-[20px] text-[var(--ink-primary)]">
          {danger && <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--state-error)]" aria-hidden />}
          {cached.title}
        </div>
        <button
          type="button"
          aria-label="关闭"
          onClick={onClose}
          className="shrink-0 rounded-[var(--radius-inner)] p-1 text-[var(--ink-muted)] transition-colors duration-[var(--motion-hover)] hover:bg-hover hover:text-[var(--ink-primary)]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <p id={messageId} className="text-[13px] leading-[20px] text-[var(--ink-secondary)]">
        {cached.message}
      </p>
      <div className="mt-5 flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          data-initial-focus={danger ? "" : undefined}
          className="inline-flex h-8 items-center rounded-[var(--radius-control)] border border-hairline px-3.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors duration-[var(--motion-hover)] hover:bg-hover hover:text-[var(--ink-primary)]"
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          data-initial-focus={danger ? undefined : ""}
          onClick={() => {
            onConfirm();
            onClose();
          }}
          className={
            danger
              ? "inline-flex h-8 items-center rounded-[var(--radius-control)] bg-[var(--state-error)] px-3.5 text-[12px] font-semibold text-[var(--sys-danger-ink)] transition duration-[var(--motion-hover)] hover:brightness-110 active:scale-[0.985]"
              : "inline-flex h-8 items-center rounded-[var(--radius-control)] bg-[var(--action-bg)] px-3.5 text-[12px] font-semibold text-[var(--action-fg)] shadow-[var(--shadow-control)] transition duration-[var(--motion-hover)] hover:brightness-[1.06] active:scale-[0.985]"
          }
        >
          {confirmLabel}
        </button>
      </div>
    </AnimatedModal>
  );
};
