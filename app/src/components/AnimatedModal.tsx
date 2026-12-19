import type React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, X } from "lucide-react";

type PresencePhase = "closed" | "entering" | "entered" | "exiting";

export function useAnimatedPresence(
  open: boolean,
  exitDurationMs = 190,
): {
  mounted: boolean;
  phase: PresencePhase;
} {
  const [phase, setPhase] = useState<PresencePhase>(open ? "entering" : "closed");

  useLayoutEffect(() => {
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
  }, [open, exitDurationMs]);

  return { mounted: open || phase !== "closed", phase };
}

interface AnimatedModalProps {
  open: boolean;
  onClose: () => void;
  panelClassName?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  children: React.ReactNode;
}

function cycleDialogFocus(e: KeyboardEvent, items: HTMLElement[], panel: HTMLElement) {
  const index = items.indexOf(document.activeElement instanceof HTMLElement ? document.activeElement : panel);
  if (index === -1 || (e.shiftKey ? index === 0 : index === items.length - 1)) {
    e.preventDefault();
    (items[e.shiftKey ? items.length - 1 : 0] ?? panel).focus();
  }
}

export const AnimatedModal: React.FC<AnimatedModalProps> = ({
  open,
  onClose,
  panelClassName = "max-w-md",
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  children,
}) => {
  const { mounted, phase } = useAnimatedPresence(open, 190);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useLayoutEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: mounted 是触发条件，面板挂载后才能接管焦点
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return;
    const previous = document.activeElement;
    const focusable = () =>
      Array.from(panel.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [tabindex]")).filter(
        (el) => !el.matches(":disabled") && el.tabIndex >= 0 && el.getClientRects().length > 0,
      );
    const items = focusable();
    (items.find((el) => el.hasAttribute("data-initial-focus")) ?? items[0] ?? panel).focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        if (document.querySelector('.float-motion[data-state="open"]')) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        closeRef.current();
      }
      if (e.key === "Tab") cycleDialogFocus(e, focusable(), panel);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [open, mounted]);

  if (!mounted) return null;

  const isVisible = phase === "entered";

  return createPortal(
    // biome-ignore lint/a11y/useKeyWithClickEvents: 点遮罩关闭只是鼠标捷径，键盘用 Esc 关闭
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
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
        className={`modal-panel glass-card relative max-h-[90vh] w-full overflow-y-auto overscroll-contain rounded-2xl border border-hairline p-5 shadow-2xl ${panelClassName}`}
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

  useEffect(() => {
    if (open) {
      setCached({ title, message });
    }
  }, [open, title, message]);

  return (
    <AnimatedModal open={open} onClose={onClose} aria-label={cached.title} panelClassName="max-w-sm">
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-zinc-100">
          {danger && <AlertTriangle className="h-4 w-4 text-rose-400" />}
          {cached.title}
        </div>
        <button type="button" aria-label="关闭" onClick={onClose} className="rounded-lg p-1 text-zinc-400 transition hover:bg-hover hover:text-zinc-100">
          <X className="h-4 w-4" />
        </button>
      </div>
      <p className="text-[12.5px] leading-relaxed text-zinc-300">{cached.message}</p>
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="rounded-lg border border-hairline px-3.5 py-1.5 text-[12px] text-zinc-300 transition hover:bg-hover">
          {cancelLabel}
        </button>
        <button
          type="button"
          onClick={() => {
            onConfirm();
            onClose();
          }}
          className={
            danger
              ? "rounded-lg bg-rose-500 px-3.5 py-1.5 text-[12px] font-medium text-white transition hover:bg-rose-400"
              : "rounded-lg bg-emerald-500 px-3.5 py-1.5 text-[12px] font-medium text-zinc-950 transition hover:bg-emerald-400"
          }
        >
          {confirmLabel}
        </button>
      </div>
    </AnimatedModal>
  );
};
