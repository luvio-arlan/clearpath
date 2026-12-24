import type React from "react";
import { Globe2 } from "lucide-react";
import { flagToCc, normalizeCc } from "../../lib/display";

/** 单色地区标记：由 ISO 代码或国旗 emoji 推出两位字母，不再渲染彩色国旗。decorative 用于旁边已有完整地区名的场景。 */
export const RegionMark: React.FC<{ cc?: string | null; flag?: string | null; size?: "sm" | "md"; className?: string; decorative?: boolean }> = ({
  cc,
  flag,
  size = "sm",
  className = "",
  decorative = false,
}) => {
  const code = normalizeCc(cc) ?? flagToCc(flag);
  const box = size === "md" ? "h-[22px] w-[30px] rounded-[6px] text-[11.5px]" : "h-[18px] w-[26px] rounded-[5px] text-[11px]";
  return (
    <span
      {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": code ?? "未知地区" })}
      className={`inline-flex shrink-0 items-center justify-center bg-fill font-semibold leading-none tracking-[0.04em] text-[var(--ink-secondary)] shadow-[inset_0_0_0_0.5px_var(--sys-hairline)] ${box} ${className}`}
    >
      {code ?? <Globe2 className="h-3 w-3 text-[var(--ink-muted)]" />}
    </span>
  );
};
