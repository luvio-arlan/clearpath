import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useModalFocus } from "../hooks/useModalFocus";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";

import { AlertTriangle, X } from "lucide-react";

export { useAnimatedPresence };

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
  const { mounted, phase } = useAnimatedPresence(open, 140);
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
  const [cached, setCached] = useState({ title, message, confirmLabel });
  const content = open ? { title, message, confirmLabel } : cached;
  const titleId = useId();
  const messageId = useId();

  useEffect(() => {
    if (open) {
      setCached({ title, message, confirmLabel });
    }
  }, [open, title, message, confirmLabel]);

  return (
    <AnimatedModal open={open} onClose={onClose} aria-labelledby={titleId} aria-describedby={messageId} panelClassName="max-w-sm">
      <div className="mb-2 flex items-start justify-between gap-3">
        <div id={titleId} className="flex min-w-0 items-center gap-2 text-[14px] font-semibold leading-[20px] text-[var(--ink-primary)]">
          {danger && <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--state-error)]" aria-hidden />}
          {content.title}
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
        {content.message}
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
          {content.confirmLabel}
        </button>
      </div>
    </AnimatedModal>
  );
};
