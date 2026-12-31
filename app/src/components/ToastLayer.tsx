import type React from "react";
import { useEffect, useState } from "react";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";

interface ToastLayerProps {
  toast: string | null;
}

/** 底部居中提示：延迟 180ms 收起，退出动画期间保留上一条文字，避免内容闪烁或瞬间消失。 */
export const ToastLayer: React.FC<ToastLayerProps> = ({ toast }) => {
  const presence = useAnimatedPresence(Boolean(toast), 180);
  const [cached, setCached] = useState("");
  useEffect(() => {
    if (toast) setCached(toast);
  }, [toast]);
  if (!presence.mounted) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-5 z-40 flex justify-center px-4">
      <div
        role="status"
        aria-live="polite"
        data-state={presence.phase === "entered" ? "open" : "closed"}
        className="toast-motion liquid-toast inline-flex max-w-[min(440px,100%)] items-start gap-2 rounded-[12px] px-4 py-2.5 text-[12px] font-medium leading-[18px] text-zinc-200"
      >
        <span className="min-w-0 break-words">{toast ?? cached}</span>
      </div>
    </div>
  );
};
