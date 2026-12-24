import type React from "react";

interface StatusBadgeProps {
  status: "optimal" | "degraded" | "critical" | "demo" | string;
  label?: string;
}

interface BadgeStyle {
  dot: string;
  pill: string;
  text: string;
  defaultLabel: string;
}

const DEGRADED: BadgeStyle = {
  dot: "bg-amber-400",
  pill: "bg-amber-500/16",
  text: "text-amber-300",
  defaultLabel: "波动",
};

const UNKNOWN: BadgeStyle = {
  dot: "bg-zinc-400",
  pill: "bg-zinc-500/14",
  text: "text-zinc-300",
  defaultLabel: "未知",
};

const CONFIG: Record<string, BadgeStyle> = {
  optimal: {
    dot: "bg-emerald-400",
    pill: "bg-emerald-500/14",
    text: "text-emerald-300",
    defaultLabel: "极佳",
  },
  demo: {
    dot: "bg-sky-400",
    pill: "bg-sky-500/14",
    text: "text-sky-300",
    defaultLabel: "演示预览",
  },
  degraded: DEGRADED,
  idle: {
    dot: "bg-zinc-400",
    pill: "bg-zinc-500/14",
    text: "text-zinc-300",
    defaultLabel: "未开启",
  },
  critical: {
    dot: "bg-rose-400",
    pill: "bg-rose-500/14",
    text: "text-rose-300",
    defaultLabel: "异常",
  },
  unknown: UNKNOWN,
};

export const StatusBadge: React.FC<StatusBadgeProps> = ({ status, label }) => {
  const style = CONFIG[status] ?? UNKNOWN;
  return (
    <span
      className={`inline-flex h-[22px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[12px] font-medium ${style.pill} ${style.text}`}
    >
      <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${style.dot}`} />
      {label ?? style.defaultLabel}
    </span>
  );
};
