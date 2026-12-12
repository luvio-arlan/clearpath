import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";

export type PopoverMode = "hud" | "menu" | "hover";
export type PopoverPlacement = "top" | "bottom";
export type PopoverPhase = "idle" | "open" | "closing";

interface VisibilityPayload {
  open: boolean;
  anchorX?: number;
  mode?: string;
  placement?: string;
}

const asMode = (v: unknown): PopoverMode | undefined =>
  v === "hud" || v === "menu" || v === "hover" ? v : undefined;
const asPlacement = (v: unknown): PopoverPlacement | undefined =>
  v === "top" || v === "bottom" ? v : undefined;

export function usePopoverMotion(defaultPlacement: PopoverPlacement) {
  const [phase, setPhase] = useState<PopoverPhase>("idle");
  const [anchorX, setAnchorX] = useState(50);
  const [mode, setMode] = useState<PopoverMode>(
    () => asMode(new URLSearchParams(window.location.search).get("mode")) ?? "hud"
  );
  const [placement, setPlacement] = useState<PopoverPlacement>(defaultPlacement);

  useEffect(() => {
    if (defaultPlacement === "bottom") setPlacement((p) => (p === "top" ? "bottom" : p));
  }, [defaultPlacement]);

  useEffect(() => {
    let active = true;
    let rafId: number | null = null;
    let unlisten: (() => void) | null = null;
    let received = false;

    const cancelFrame = () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = null;
    };
    const moveAnchor = (x?: number) => {
      if (typeof x === "number" && Number.isFinite(x)) setAnchorX(x);
    };
    const enter = (x?: number) => {
      cancelFrame();
      moveAnchor(x);
      setPhase("idle");
      rafId = window.requestAnimationFrame(() => {
        if (active) setPhase("open");
      });
    };
    const exit = (x?: number) => {
      cancelFrame();
      moveAnchor(x);
      setPhase((p) => (p === "idle" ? "idle" : "closing"));
    };

    if (!isTauriRuntime()) {
      enter(50);
      return () => {
        active = false;
        cancelFrame();
      };
    }

    subscribeEvent<VisibilityPayload | boolean>("cockpit://popover-visibility", (payload) => {
      if (!active) return;
      received = true;
      const p: VisibilityPayload = typeof payload === "boolean" ? { open: payload } : payload;
      const nextMode = asMode(p.mode);
      const nextPlacement = asPlacement(p.placement);
      if (nextMode) setMode(nextMode);
      if (nextPlacement) setPlacement(nextPlacement);
      if (p.open) enter(p.anchorX);
      else exit(p.anchorX);
    })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {})
      .then(() => (active && !received ? getCurrentWindow().isVisible() : false))
      .then((shown) => {
        if (active && !received && shown) enter();
      })
      .catch(() => {});

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      received = true;
      exit();
      api.hidePopover().catch(() => {});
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
    const timer = window.setTimeout(() => setPhase("idle"), 185);
    return () => window.clearTimeout(timer);
  }, [phase]);

  const transformOrigin = `${anchorX.toFixed(1)}% ${placement === "bottom" ? "100%" : "0%"}`;
  return { mode, placement, phase, transformOrigin };
}
