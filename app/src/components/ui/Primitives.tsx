import React from "react";
import {
  ArrowRightLeft,
  Ban,
  Bot,
  Clapperboard,
  Layers,
  LifeBuoy,
  Route,
  Scale,
  Zap,
} from "lucide-react";
import type { GroupIntent } from "../../lib/display";
import { delayTone, formatDelay, type DelayTone } from "../../lib/lines";

export { RegionMark } from "./RegionMark";

export type Tone = "emerald" | "sky" | "amber" | "rose" | "zinc";

export const TONE_DOT: Record<Tone, string> = {
  emerald: "bg-emerald-400",
  sky: "bg-sky-400",
  amber: "bg-amber-400",
  rose: "bg-rose-400",
  zinc: "bg-zinc-500",
};

export const TONE_TEXT: Record<Tone, string> = {
  emerald: "text-emerald-300",
  sky: "text-sky-300",
  amber: "text-amber-300",
  rose: "text-rose-300",
  zinc: "text-zinc-400",
};

export const StatusDot: React.FC<{ tone: Tone; pulse?: boolean }> = ({ tone, pulse }) => (
  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${TONE_DOT[tone]} ${pulse ? "line-pill-pending" : ""}`} />
);

export const CardHeader: React.FC<{ title: React.ReactNode; subtitle?: React.ReactNode; accessory?: React.ReactNode }> = ({
  title,
  subtitle,
  accessory,
}) => (
  <header className="flex h-9 shrink-0 items-center gap-3">
    <div className="min-w-0 flex-1">
      <div className="truncate text-[13px] font-semibold leading-[18px] tracking-[-0.01em] text-zinc-100">{title}</div>
      {subtitle && <div className="truncate text-[11.5px] leading-4 text-zinc-500">{subtitle}</div>}
    </div>
    {accessory && <div className="flex shrink-0 items-center gap-1.5">{accessory}</div>}
  </header>
);

interface ButtonProps {
  children?: React.ReactNode;
  icon?: React.ReactNode;
  label?: string;
  title?: string;
  onClick?: () => void;
  disabled?: boolean;
  busy?: boolean;
}

export const IconButton: React.FC<ButtonProps> = ({ icon, label, title, onClick, disabled, busy }) => (
  <button
    type="button"
    aria-label={label}
    aria-busy={busy}
    title={title ?? label}
    disabled={disabled}
    onClick={onClick}
    className="lg-glass-pill flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-300 hover:text-zinc-100 disabled:opacity-45"
  >
    {icon}
  </button>
);

export const PillButton: React.FC<ButtonProps> = ({ children, icon, title, onClick, disabled, busy }) => (
  <button
    type="button"
    title={title}
    aria-busy={busy}
    disabled={disabled}
    onClick={onClick}
    className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full pl-2.5 pr-3 text-[12px] font-medium text-zinc-200 disabled:opacity-45"
  >
    {icon}
    {children}
  </button>
);

const DELAY_DOT: Record<DelayTone, string> = {
  good: "bg-emerald-400",
  fair: "bg-amber-400",
  slow: "bg-orange-500",
  fail: "bg-rose-400",
  unknown: "bg-zinc-500/60",
};

/** 延迟：小圆点表达质量，数字保持中性色等宽，避免整行彩色胶囊。 */
export const Latency: React.FC<{ ms: number | null | undefined; pending?: boolean; className?: string }> = ({ ms, pending, className = "" }) => {
  const tone = delayTone(ms);
  return (
    <span className={`inline-flex shrink-0 items-center justify-end gap-1.5 font-mono-num text-[12px] ${className}`}>
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${DELAY_DOT[tone]} ${pending ? "line-pill-pending" : ""}`} />
      <span className={`w-[38px] text-right ${tone === "fail" ? "text-rose-300" : tone === "unknown" ? "text-zinc-500" : "text-zinc-300"}`}>
        {formatDelay(ms)}
      </span>
    </span>
  );
};

const GROUP_ICON: Record<GroupIntent, React.ComponentType<{ className?: string; strokeWidth?: number }>> = {
  select: Route,
  auto: Zap,
  fallback: LifeBuoy,
  balance: Scale,
  ai: Bot,
  media: Clapperboard,
  direct: ArrowRightLeft,
  reject: Ban,
  other: Layers,
};

export const GroupGlyph: React.FC<{ intent: GroupIntent; active?: boolean; size?: "sm" | "md" }> = ({ intent, active, size = "md" }) => {
  const Icon = GROUP_ICON[intent];
  const box = size === "sm" ? "h-6 w-6 rounded-[7px]" : "h-8 w-8 rounded-[9px]";
  return (
    <span
      className={`flex shrink-0 items-center justify-center transition-colors ${box} ${
        active ? "bg-[var(--sys-accent)] text-[var(--sys-accent-ink)]" : "bg-fill text-zinc-300"
      }`}
    >
      <Icon className={size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4"} strokeWidth={2} />
    </span>
  );
};
