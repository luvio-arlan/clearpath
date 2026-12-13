import brandIcon from "../../src-tauri/icons/128x128.png";
import type React from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { RegionMark } from "../components/ui/RegionMark";
import { StatusBadge } from "../components/StatusBadge";
import { formatSpeed } from "../lib/format";
import { latencyGrade, LATENCY_TEXT } from "../lib/latency";
import { formatDelay } from "../lib/lines";
import { localTray } from "../lib/tray";
import type { TelemetrySnapshot } from "../types/telemetry";

export const TrayIdentity: React.FC<{
  title: string;
  subtitle?: string;
  cc?: string | null;
  flag?: string | null;
}> = ({ title, subtitle, cc, flag }) => (
  <div className="flex min-w-0 flex-1 items-center gap-[10px]">
    {cc || flag ? <RegionMark cc={cc} flag={flag} size="md" /> : <img alt="" src={brandIcon} width={30} height={30} />}
    <div className="flex min-w-0 flex-col gap-[3px]">
      <div className="truncate text-[14px] font-semibold leading-[20px]" data-tip-overflow="">
        {title}
      </div>
      {subtitle && <div className="truncate text-[11.5px] leading-[17px] text-zinc-500">{subtitle}</div>}
    </div>
  </div>
);

export const TrayMetric: React.FC<{ label: React.ReactNode; children: React.ReactNode; color?: string }> = ({ label, children, color }) => (
  <div className="flex min-w-0 flex-col gap-[4px]">
    <div className="flex items-center gap-1 whitespace-nowrap text-[11.5px] leading-[17px] text-zinc-400">{label}</div>
    <div className={`truncate font-mono-num text-[15px] font-semibold leading-[21px] ${color ?? "text-zinc-100"}`}>{children}</div>
  </div>
);

export const TraySpeed: React.FC<{ up?: boolean; rate?: number | null }> = ({ up, rate }) => {
  const Icon = up ? ArrowUp : ArrowDown;
  const speed = rate == null ? null : formatSpeed(rate);
  return (
    <TrayMetric
      label={
        <>
          <Icon className={`h-3.5 w-3.5 ${up ? "text-sky-400" : "text-emerald-400"}`} />
          {up ? "上传" : "下载"}
        </>
      }
    >
      {speed?.value ?? "—"} <span className="text-[11px] font-medium text-zinc-400">{speed?.unit}</span>
    </TrayMetric>
  );
};

export const TrayDelay: React.FC<{ delay: number | null; vps?: boolean }> = ({ delay, vps }) => (
  <TrayMetric label={vps ? "VPS 延迟" : "线路延迟"} color={LATENCY_TEXT[latencyGrade(delay)]}>
    {formatDelay(delay)}
  </TrayMetric>
);

export const TrayHoverCard: React.FC<{ snapshot: TelemetrySnapshot | null }> = ({ snapshot }) => {
  const local = localTray(snapshot);
  return (
    <div className="flex h-full flex-col gap-[12px]">
      <header className="flex h-[36px] items-center gap-2">
        <TrayIdentity title={local.title} cc={local.cc} />
        <StatusBadge {...local.badge} />
      </header>
      <div className="grid h-[54px] grid-cols-3 items-end gap-2 border-t border-hairline">
        <TraySpeed rate={local.down} />
        <TraySpeed up rate={local.up} />
        <TrayDelay delay={local.delay} />
      </div>
    </div>
  );
};
