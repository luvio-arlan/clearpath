import { reportError } from "./report.ts";
import type { TrafficFrame } from "../types/traffic";

/** The WebView stays authoritative until the native view acknowledges the paint. */
export function createNativeSurface<T>(send: (frame: T | null) => Promise<boolean>, cover: (shown: boolean) => void, fallback: () => void) {
  let request = 0;
  let active = false;
  let disabled = false;
  function clear() {
    if (!active) return;
    active = false;
    request++;
    cover(false);
    void send(null).catch(reportError("traffic.clear"));
  }
  function paint(frame: T) {
    if (disabled) return false;
    const id = ++request;
    active = true;
    const finish = (ok: boolean) => {
      if (id !== request) return;
      if (ok) return cover(true);
      disabled = true;
      clear();
      fallback();
    };
    void send(frame).then(finish, (error) => {
      reportError("traffic.paint")(error);
      finish(false);
    });
    return true;
  }
  return { paint, clear, active: () => active };
}

export function trafficSurface(
  plot: HTMLElement,
  clip: HTMLElement,
  markers: HTMLElement,
  send: (frame: TrafficFrame | null) => Promise<boolean>,
  interrupt: () => void,
  reveal: () => void,
) {
  let covered = false;
  const surface = createNativeSurface(
    send,
    (shown) => {
      if (covered === shown) return;
      covered = shown;
      if (!shown) reveal();
      clip.style.visibility = markers.style.visibility = shown ? "hidden" : "";
    },
    interrupt,
  );
  // The permanently visible line picker beside the plot is also a listbox.
  const blocked = () =>
    document.hidden ||
    !plot.isConnected ||
    !!document.querySelector(
      '.float-motion, .line-sheet, [role="dialog"]:not([inert][data-state="closed"]), [role="alertdialog"], body > [role="listbox"], [role="menu"], [data-overlay]',
    );
  function interruptIfActive() {
    if (!surface.active()) return;
    surface.clear();
    interrupt();
  }
  // A separate native layer must never float above web menus, modals or a new route.
  const observer = new MutationObserver((records) => {
    if (!surface.active()) return;
    if (records.some((r) => r.target === document.body || r.target === document.documentElement) || blocked()) interruptIfActive();
  });
  observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ["aria-modal", "open", "inert"] });
  observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  const onScroll = ({ target }: Event) => {
    if (target instanceof Node && target.contains(plot)) interruptIfActive();
  };
  window.addEventListener("resize", interruptIfActive);
  window.addEventListener("pagehide", surface.clear);
  document.addEventListener("scroll", onScroll, true);
  return {
    paint(frame: Omit<TrafficFrame, "bounds" | "viewport">) {
      if (blocked()) return false;
      const { left, top, width, height } = plot.getBoundingClientRect();
      if (width < 8 || left < 0 || top < 0 || left + width > innerWidth + 1 || top + height > innerHeight + 1) return false;
      for (const x of [0.1, 0.5, 0.9]) {
        for (const y of [0.1, 0.5, 0.9]) {
          const hit = document.elementFromPoint(left + width * x, top + height * y);
          if (!hit || !plot.contains(hit)) return false;
        }
      }
      return surface.paint({ ...frame, bounds: [left, top, width, height], viewport: [innerWidth, innerHeight] });
    },
    clear: surface.clear,
    active: surface.active,
    covered: () => covered,
    dispose() {
      observer.disconnect();
      window.removeEventListener("resize", interruptIfActive);
      window.removeEventListener("pagehide", surface.clear);
      document.removeEventListener("scroll", onScroll, true);
      surface.clear();
    },
  };
}
