import { isImeKey } from "../lib/shortcuts";
import { type FocusEvent, useEffect, useId, useRef, useState } from "react";

// 悬停与键盘聚焦临时预览。点击可固定，第二次点击即使指针仍在按钮上也能关闭。
export function useDetailTip() {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<"preview" | "pinned" | null>(null);
  const open = mode !== null;
  const preview = () => setMode((current) => current ?? "preview");
  const close = () => setMode(null);

  useEffect(() => {
    if (!open) return;
    const ac = new AbortController();
    const options = { capture: true, signal: ac.signal };
    const outside = (event: Event) => {
      if (event.target instanceof Node && !ref.current?.contains(event.target)) setMode(null);
    };
    document.addEventListener("pointerdown", outside, options);
    document.addEventListener("focusin", outside, options);
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape" && !isImeKey(event)) setMode(null);
      },
      options,
    );
    window.addEventListener("blur", () => setMode(null), { signal: ac.signal });
    return () => ac.abort();
  }, [open]);

  return {
    wrapper: {
      ref,
      onMouseEnter: preview,
      onMouseLeave: () => setMode((current) => (current === "preview" ? null : current)),
    },
    button: {
      "aria-expanded": open,
      "aria-controls": id,
      "aria-describedby": open ? id : undefined,
      onClick: () => setMode((current) => (current === "pinned" ? null : "pinned")),
      onFocus: (event: FocusEvent<HTMLButtonElement>) => {
        if (event.currentTarget.matches(":focus-visible")) preview();
      },
      onBlur: close,
    },
    content: { id, hidden: !open },
  };
}
