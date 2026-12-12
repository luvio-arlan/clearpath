import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { computeTooltipLayout, overflowTip, tooltipAnchor, type TooltipLayout } from "../lib/tooltipPosition";

interface ActiveTip {
  el: HTMLElement;
  text: string;
  pointer: { x: number; y: number } | null;
}

const SHOW_DELAY_MS = 220;
const WARM_DELAY_MS = 45;
const WARM_WINDOW_MS = 550;

export const LiquidTooltipLayer: React.FC = () => {
  const [tip, setTip] = useState<ActiveTip | null>(null);
  const [layout, setLayout] = useState<TooltipLayout | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const savedTitles = new WeakMap<HTMLElement, string>();
    let hoveredEl: HTMLElement | null = null;
    let showTimer: number | null = null;
    let lastDismissedAt = 0;
    let pointer: { x: number; y: number } | null = null;

    const clearShowTimer = () => {
      if (showTimer !== null) {
        window.clearTimeout(showTimer);
        showTimer = null;
      }
    };

    const restoreTitle = (el: HTMLElement) => {
      const original = savedTitles.get(el);
      if (original !== undefined) {
        savedTitles.delete(el);
        if (!el.hasAttribute("title")) {
          el.setAttribute("title", original);
        }
      }
    };

    const dismiss = (markWarm: boolean) => {
      clearShowTimer();
      if (hoveredEl) {
        restoreTitle(hoveredEl);
        hoveredEl = null;
      }
      setTip((prev) => {
        if (prev && markWarm) lastDismissedAt = Date.now();
        return null;
      });
    };

    const findTipTarget = (node: EventTarget | null): HTMLElement | null => {
      if (!(node instanceof Element)) return null;
      const el = node.closest<HTMLElement>("[data-tip-overflow], [data-tip], [title]");
      if (!el || el.closest("[role='tooltip']")) return null;
      return el;
    };

    const extractText = (el: HTMLElement): string => {
      if (el.hasAttribute("data-tip-overflow")) return overflowTip(el);
      const dataTip = el.getAttribute("data-tip")?.trim();
      if (dataTip) return dataTip;
      const nativeTitle = el.getAttribute("title")?.trim();
      if (nativeTitle) {
        savedTitles.set(el, nativeTitle);
        el.removeAttribute("title");
        return nativeTitle;
      }
      return savedTitles.get(el) ?? "";
    };

    const scheduleShow = (el: HTMLElement) => {
      if (hoveredEl === el) return;
      if (hoveredEl) restoreTitle(hoveredEl);
      clearShowTimer();

      const text = extractText(el);
      if (!text) {
        hoveredEl = null;
        setTip(null);
        return;
      }
      hoveredEl = el;
      const delay = Date.now() - lastDismissedAt < WARM_WINDOW_MS ? WARM_DELAY_MS : SHOW_DELAY_MS;
      showTimer = window.setTimeout(() => {
        showTimer = null;
        if (hoveredEl === el && el.isConnected) {
          setTip({ el, text, pointer });
        }
      }, delay);
    };

    const onPointerMove = (e: PointerEvent) => {
      pointer = { x: e.clientX, y: e.clientY };
    };

    const onPointerOver = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      pointer = { x: e.clientX, y: e.clientY };
      const target = findTipTarget(e.target);
      if (target) scheduleShow(target);
      else if (hoveredEl) dismiss(true);
    };

    const onPointerOut = (e: PointerEvent) => {
      if (!hoveredEl) return;
      const next = findTipTarget(e.relatedTarget);
      if (next === hoveredEl) return;
      if (next) scheduleShow(next);
      else dismiss(true);
    };

    const onFocusIn = (e: FocusEvent) => {
      pointer = null;
      const target = findTipTarget(e.target);
      if (target && target.matches(":focus-visible")) scheduleShow(target);
    };

    const onFocusOut = () => dismiss(false);
    const onPointerDown = () => dismiss(false);
    const onScroll = () => dismiss(false);
    const onBlur = () => dismiss(false);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss(false);
    };

    document.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
    document.addEventListener("pointerover", onPointerOver, true);
    document.addEventListener("pointerout", onPointerOut, true);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("keydown", onKeyDown, true);

    return () => {
      clearShowTimer();
      if (hoveredEl) restoreTitle(hoveredEl);
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("pointerover", onPointerOver, true);
      document.removeEventListener("pointerout", onPointerOut, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);

  useLayoutEffect(() => {
    if (!tip || !tip.el.isConnected || !tipRef.current) {
      setLayout(null);
      return;
    }
    const anchorRect = tip.el.getBoundingClientRect();
    if (anchorRect.width === 0 && anchorRect.height === 0) {
      setLayout(null);
      return;
    }
    const tipRect = tipRef.current.getBoundingClientRect();
    setLayout(
      computeTooltipLayout(
        tooltipAnchor(anchorRect, tip.pointer),
        tipRect.width,
        tipRect.height,
        window.innerWidth,
        window.innerHeight,
      ),
    );
  }, [tip]);

  if (!tip) return null;

  const enterY = layout?.placement === "bottom" ? "-4px" : "4px";
  return createPortal(
    <div
      ref={tipRef}
      role="tooltip"
      className={`liquid-tooltip pointer-events-none fixed z-[9999] max-w-[280px] rounded-[11px] px-2.5 py-1.5 text-[11.5px] font-medium leading-[1.45] whitespace-pre-line ${
        layout ? "liquid-tooltip-motion" : "opacity-0"
      }`}
      style={
        {
          left: layout?.left ?? -9999,
          top: layout?.top ?? -9999,
          "--tip-enter-y": enterY,
        } as React.CSSProperties
      }
    >
      {tip.text}
    </div>,
    document.body,
  );
};
