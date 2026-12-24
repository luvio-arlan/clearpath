import type React from "react";
import { ArrowRightLeft, Ban, Bot, Clapperboard, Layers, LifeBuoy, Route, Scale, Zap } from "lucide-react";
import type { GroupIntent } from "../../lib/display";
import { formatDelay } from "../../lib/lines";
import { LATENCY_DOT, LATENCY_LABEL, latencyGrade } from "../../lib/latency";

export { RegionMark } from "./RegionMark";

export type Tone = "emerald" | "sky" | "amber" | "rose" | "zinc";

const TONE_DOT: Record<Tone, string> = {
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

interface CardHeaderProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  accessory?: React.ReactNode;
  /** 标题层级：卡片默认 h3；落在「出口与 AI 检测」等独立面板时可传 h2。 */
  as?: "h2" | "h3";
  titleId?: string;
}

export const CardHeader: React.FC<CardHeaderProps> = ({ title, subtitle, accessory, as: Heading = "h3", titleId }) => (
  <header className="flex min-h-9 shrink-0 items-center gap-3">
    <div className="min-w-0 flex-1">
      <Heading id={titleId} className="card-title truncate text-[14px] font-semibold leading-[20px] tracking-[-0.01em] text-[var(--ink-primary)]">
        {title}
      </Heading>
      {subtitle && <div className="truncate text-[12px] leading-[17px] text-[var(--ink-muted)]">{subtitle}</div>}
    </div>
    {accessory && <div className="flex shrink-0 items-center gap-1.5">{accessory}</div>}
  </header>
);

interface IconButtonProps {
  icon: React.ReactNode;
  /** 可访问名称必须非空：读屏软件只读这个名字。 */
  label: string;
  title?: string;
  onClick?: () => void;
  disabled?: boolean;
  busy?: boolean;
}

export const IconButton: React.FC<IconButtonProps> = ({ icon, label, title, onClick, disabled, busy }) => (
  <button
    type="button"
    aria-label={label}
    aria-busy={busy || undefined}
    title={title ?? label}
    disabled={disabled || busy}
    onClick={busy ? undefined : onClick}
    className="lg-glass-pill flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-45"
  >
    {icon}
  </button>
);

interface PillButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  children?: React.ReactNode;
  icon?: React.ReactNode;
  title?: string;
  onClick?: () => void;
  disabled?: boolean;
  busy?: boolean;
}

/** busy 时保留宽度（子内容不换字）并拦截重复激活；原生属性透传给按钮。 */
export const PillButton: React.FC<PillButtonProps> = ({ children, icon, title, onClick, disabled, busy, className = "", ...rest }) => (
  <button
    {...rest}
    type="button"
    title={title}
    aria-busy={busy || undefined}
    data-busy={busy || undefined}
    disabled={disabled}
    onClick={busy ? undefined : onClick}
    className={`lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full pl-2.5 pr-3 text-[12px] font-medium text-[var(--ink-secondary)] disabled:cursor-not-allowed disabled:opacity-45 ${busy ? "cursor-progress" : ""} ${className}`.trim()}
  >
    {icon}
    {children}
  </button>
);

/** 延迟：小圆点表达分档，数字保持中性色等宽，避免整行彩色胶囊。 */
export const Latency: React.FC<{ ms: number | null | undefined; pending?: boolean; className?: string }> = ({ ms, pending, className = "" }) => {
  const grade = latencyGrade(ms);
  const timeout = ms != null && ms <= 0;
  return (
    <span title={LATENCY_LABEL[grade]} className={`inline-flex shrink-0 items-center justify-end gap-1.5 font-mono-num text-[12px] ${className}`}>
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${LATENCY_DOT[grade]} ${pending ? "line-pill-pending" : ""}`} />
      <span className={`min-w-[38px] text-right ${timeout ? "text-rose-300" : grade === "unknown" ? "text-zinc-500" : "text-zinc-300"}`}>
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
        active ? "bg-[var(--sys-accent)] text-[var(--sys-accent-ink)]" : "bg-fill text-[var(--ink-secondary)]"
      }`}
    >
      <Icon className={size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4"} strokeWidth={2} />
    </span>
  );
};
