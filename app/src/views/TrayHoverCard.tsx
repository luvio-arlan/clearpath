import brandIcon from "../../src-tauri/icons/128x128.png";
import type React from "react";
import { ArrowDown, ArrowUp, Clock3 } from "lucide-react";
import { RegionMark } from "../components/ui/RegionMark";
import { StatusBadge } from "../components/StatusBadge";
import { formatSpeed } from "../lib/format";
import { latencyGrade, LATENCY_DOT, LATENCY_LABEL } from "../lib/latency";
import { formatDelay } from "../lib/lines";
import { localTray } from "../lib/tray";
import type { TelemetrySnapshot } from "../types/telemetry";

export const TrayIdentity: React.FC<{
  title: string;
  subtitle?: string;
  cc?: string | null;
  flag?: string | null;
}> = ({ title, subtitle, cc, flag }) => (
  <div className="flex min-w-0 flex-1 items-center gap-[var(--space-3)]">
    {cc || flag ? <RegionMark cc={cc} flag={flag} size="md" /> : <img className="shrink-0" alt="" src={brandIcon} width={32} height={32} />}
    <div className="flex min-w-0 flex-col gap-[var(--space-1)]">
      <div className="truncate text-[14px] font-semibold leading-[20px] text-[var(--ink-primary)]" title={title}>
        {title}
      </div>
      {subtitle && (
        <div className="truncate text-[12px] leading-[16px] text-[var(--ink-secondary)]" title={subtitle}>
          {subtitle}
        </div>
      )}
    </div>
  </div>
);

interface TrayMetricProps {
  label: React.ReactNode;
  children: React.ReactNode;
  color?: string;
  prominent?: boolean;
  title?: string;
}

export const TrayMetric: React.FC<TrayMetricProps> = ({ label, children, color, prominent, title }) => (
  <div className="flex min-w-0 flex-col gap-[var(--space-1)]" title={title}>
    <div className="flex items-center gap-[var(--space-1)] whitespace-nowrap text-[12px] leading-[16px] text-[var(--ink-secondary)]">{label}</div>
    <div
      className={`truncate font-mono-num font-semibold ${prominent ? "text-[length:var(--type-metric)] leading-[24px]" : "text-[16px] leading-[20px]"} ${color ?? "text-[var(--ink-primary)]"}`}
    >
      {children}
    </div>
  </div>
);

export const TraySpeed: React.FC<{ up?: boolean; rate?: number | null; prominent?: boolean }> = ({ up, rate, prominent }) => {
  const Icon = up ? ArrowUp : ArrowDown;
  const speed = rate != null && Number.isFinite(rate) && rate >= 0 ? formatSpeed(rate) : null;
  return (
    <TrayMetric
      prominent={prominent}
      label={
        <>
          <Icon aria-hidden size={14} strokeWidth={2.5} className={up ? "text-[var(--chart-up)]" : "text-[var(--chart-down)]"} />
          {up ? "上传" : "下载"}
        </>
      }
    >
      {speed ? (
        <>
          {speed.value} <span className="text-[12px] font-medium leading-none text-[var(--ink-muted)]">{speed.unit}</span>
        </>
      ) : (
        "—"
      )}
    </TrayMetric>
  );
};

export const TrayDelay: React.FC<{ delay: number | null; vps?: boolean; prominent?: boolean }> = ({ delay, vps, prominent }) => {
  const grade = latencyGrade(delay);
  const color = grade === "bad" ? "text-[var(--state-error)]" : grade === "slow" ? "text-[var(--state-warn)]" : undefined;
  return (
    <TrayMetric
      prominent={prominent}
      label={
        <>
          <Clock3 aria-hidden size={14} />
          {vps ? "VPS 延迟" : "线路延迟"}
        </>
      }
      title={grade === "unknown" ? undefined : LATENCY_LABEL[grade]}
      color={color}
    >
      <span aria-hidden className={`mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle ${LATENCY_DOT[grade]}`} />
      <span className="sr-only">{LATENCY_LABEL[grade]}</span>
      {formatDelay(delay)}
    </TrayMetric>
  );
};

export const TrayHoverCard: React.FC<{ snapshot: TelemetrySnapshot | null }> = ({ snapshot }) => {
  const local = localTray(snapshot);
  return (
    <div className="flex h-full flex-col gap-[var(--space-3)]">
      <header className="flex h-[36px] shrink-0 items-center gap-[var(--space-2)]">
        <TrayIdentity title={local.title} cc={local.cc} />
        <StatusBadge {...local.badge} />
      </header>
      <div className="grid h-[54px] grid-cols-3 items-end gap-[var(--space-2)] border-t border-hairline">
        <TraySpeed prominent rate={local.down} />
        <TraySpeed prominent up rate={local.up} />
        <TrayDelay prominent delay={local.delay} />
      </div>
    </div>
  );
};
