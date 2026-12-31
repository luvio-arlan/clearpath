import { useEffect, useLayoutEffect, useState } from "react";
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

  const closed = phase === "closed";
  useLayoutEffect(() => {
    if (!open && closed) return;
    if (reduced) {
      setPhase(open ? "entered" : "closed");
      return;
    }
    if (!open) {
      setPhase("exiting");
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
  }, [open, closed, exitDurationMs, reduced]);

  return { mounted: reduced ? open : open || phase !== "closed", phase: reduced ? (open ? "entered" : "closed") : phase };
}
