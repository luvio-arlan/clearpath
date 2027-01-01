import { isImeKey } from "../lib/shortcuts";
import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { prefersReducedMotion } from "../lib/motion";
import { reportError } from "../lib/report";

type PopoverMode = "hud" | "menu" | "hover";
type PopoverPlacement = "top" | "bottom";
type PopoverPhase = "idle" | "open" | "closing";

interface VisibilityPayload {
  seq?: number;
  open: boolean;
  anchorX?: number;
  mode?: string;
  placement?: string;
}

const asMode = (v: unknown): PopoverMode | undefined => (v === "hud" || v === "menu" || v === "hover" ? v : undefined);
const asPlacement = (v: unknown): PopoverPlacement | undefined => (v === "top" || v === "bottom" ? v : undefined);

export function usePopoverMotion(defaultPlacement: PopoverPlacement) {
  const [phase, setPhase] = useState<PopoverPhase>("idle");
  const [anchorX, setAnchorX] = useState(50);
  const [mode, setMode] = useState<PopoverMode>(() => asMode(new URLSearchParams(window.location.search).get("mode")) ?? "hud");
  const [placement, setPlacement] = useState<PopoverPlacement>(defaultPlacement);
  const receivedPlacementRef = useRef(false);
  const lastSeq = useRef(0);

  useEffect(() => {
    if (defaultPlacement === "bottom" && !receivedPlacementRef.current) {
      setPlacement((p) => (p === "top" ? "bottom" : p));
    }
  }, [defaultPlacement]);

  useEffect(() => {
    let active = true;
    let rafId: number | null = null;
    let openTimer: number | null = null;
    let unlisten: (() => void) | null = null;
    let received = false;

    const cancelFrame = () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = null;
      if (openTimer !== null) window.clearTimeout(openTimer);
      openTimer = null;
    };
    const moveAnchor = (x?: number) => {
      if (typeof x === "number" && Number.isFinite(x)) setAnchorX(x);
    };
    const enter = (x?: number) => {
      cancelFrame();
      moveAnchor(x);
      setPhase((p) => (p === "open" ? "open" : "idle"));
      const openNow = () => {
        cancelFrame();
        if (active) setPhase("open");
      };
      rafId = window.requestAnimationFrame(openNow);
      // 刚从隐藏态唤醒的 macOS WKWebView 可能延迟一拍 rAF；兜底定时器保证单击必显。
      openTimer = window.setTimeout(openNow, 32);
    };
    const exit = (x?: number) => {
      cancelFrame();
      moveAnchor(x);
      if (prefersReducedMotion()) setPhase("idle");
      else setPhase((p) => (p === "idle" ? "idle" : "closing"));
    };

    if (!isTauriRuntime()) {
      enter(50);
      return () => {
        active = false;
        cancelFrame();
      };
    }

    const receive = (payload: VisibilityPayload | boolean) => {
      if (!active) return;
      const p: VisibilityPayload = typeof payload === "boolean" ? { open: payload } : payload;
      if (p.seq != null) {
        if (p.seq <= lastSeq.current) return;
        lastSeq.current = p.seq;
      }
      received = true;
      const nextMode = asMode(p.mode);
      const nextPlacement = asPlacement(p.placement);
      if (nextMode) setMode(nextMode);
      if (nextPlacement) {
        receivedPlacementRef.current = true;
        setPlacement(nextPlacement);
      }
      if (p.open) enter(p.anchorX);
      else exit(p.anchorX);
    };
    subscribeEvent<VisibilityPayload | boolean>("cockpit://popover-visibility", receive)
      .then(async (fn) => {
        if (!active) return fn();
        unlisten = fn;
        if (!received) receive(await api.popoverVisibility());
      })
      .catch(reportError("popover.motion"))
      .then(() => (active && !received ? getCurrentWindow().isVisible() : false))
      .then((shown) => {
        if (active && !received && shown) enter();
      })
      .catch(reportError("popover.motion"));

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isImeKey(e)) return;
      received = true;
      exit();
      api.hidePopover().catch(reportError("popover.hide"));
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      active = false;
      cancelFrame();
      window.removeEventListener("keydown", onKeyDown);
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (phase !== "closing") return;
    // 与 --motion-tray-exit 同步；重新打开时不要卸载新面板。
    const timer = window.setTimeout(() => setPhase((current) => (current === "closing" ? "idle" : current)), 150);
    return () => window.clearTimeout(timer);
  }, [phase]);

  const transformOrigin = `${anchorX.toFixed(1)}% ${placement === "bottom" ? "100%" : "0%"}`;
  return { mode, placement, phase, transformOrigin };
}
