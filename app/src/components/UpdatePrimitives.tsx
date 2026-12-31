import type React from "react";
import { useId } from "react";
import { AlertTriangle, Check, ArrowDownToLine, WifiOff } from "lucide-react";

export type OrbitalSpinnerStatus = "running" | "offline" | "available" | "verifying" | "complete" | "failed";

export const UpdateOrbitalSpinner: React.FC<{
  size?: number;
  status?: OrbitalSpinnerStatus;
  spinning?: boolean;
}> = ({ size = 56, status = "running", spinning = true }) => {
  const uid = useId();
  const isSpinning = spinning && (status === "running" || status === "verifying");

  const headColor =
    status === "complete" || status === "verifying" ? "var(--update-ring-verify)" : status === "failed" ? "var(--update-ring-fail)" : "var(--update-ring-head)";

  const auraBg =
    status === "complete" || status === "verifying"
      ? "var(--update-aura-verifying)"
      : status === "failed"
        ? "var(--update-aura-failed)"
        : "var(--update-aura-running)";

  const auraSize = Math.round(size * 1.9);

  return (
    <div className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }} data-orbital-status={status}>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute rounded-full"
        style={{
          width: auraSize,
          height: auraSize,
          background: auraBg,
          opacity: isSpinning ? 1 : 0.72,
        }}
      />

      <svg width={size} height={size} viewBox="0 0 56 56" fill="none" aria-hidden="true" className="relative overflow-visible">
        <defs>
          <linearGradient id={`${uid}-arc`} x1="28" y1="4" x2="28" y2="52" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={headColor} stopOpacity="1" />
            <stop offset="68%" stopColor={headColor} stopOpacity="0.86" />
            <stop offset="100%" stopColor={headColor} stopOpacity="0.06" />
          </linearGradient>
        </defs>

        <circle cx="28" cy="28" r="23" stroke="var(--update-ring-track)" strokeWidth="2.1" />

        {isSpinning ? (
          <g className="update-orbital-arc">
            <circle cx="28" cy="28" r="23" stroke={`url(#${uid}-arc)`} strokeWidth="2.4" strokeLinecap="round" strokeDasharray="66 80" strokeDashoffset="14" />
          </g>
        ) : (
          <circle cx="28" cy="28" r="23" stroke={headColor} strokeWidth="2.2" />
        )}

        {isSpinning && <circle cx="28" cy="28" r={status === "verifying" ? 7.2 : 6.6} fill={headColor} />}
      </svg>

      {status === "available" && <ArrowDownToLine aria-hidden className="absolute h-5 w-5" style={{ color: headColor }} />}
      {status === "offline" && <WifiOff aria-hidden className="absolute h-5 w-5" style={{ color: headColor }} />}
      {status === "complete" && (
        <Check className="absolute" style={{ width: size * 0.38, height: size * 0.38, color: "var(--update-ring-verify)" }} strokeWidth={2.5} />
      )}
      {status === "failed" && (
        <AlertTriangle className="absolute" style={{ width: size * 0.36, height: size * 0.36, color: "var(--update-ring-fail)" }} strokeWidth={2.2} />
      )}
    </div>
  );
};

interface UpdateMeterBarProps {
  value: number;
  height?: number;
  indeterminate?: boolean;
  tone?: "progress" | "verify";
  "aria-label"?: string;
}

export const UpdateMeterBar: React.FC<UpdateMeterBarProps> = ({
  value,
  height = 8,
  indeterminate = false,
  tone = "progress",
  "aria-label": ariaLabel = "更新进度",
}) => {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  const pct = Math.round(clamped * 1000) / 10;
  const start = tone === "verify" ? "var(--update-verify-start)" : "var(--update-progress-start)";
  const end = tone === "verify" ? "var(--update-verify-end)" : "var(--update-progress-end)";
  const glow = tone === "verify" ? "var(--update-verify-glow)" : "var(--update-progress-glow)";
  const fillBg = `linear-gradient(90deg, ${start}, ${end})`;

  return (
    <div
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(clamped * 100)}
      className="relative w-full overflow-hidden rounded-full"
      style={{ height, background: "var(--update-track)" }}
    >
      {indeterminate ? (
        <div className="update-meter-indeterminate h-full rounded-full" style={{ background: fillBg, boxShadow: glow }} />
      ) : (
        <div
          className="relative h-full rounded-full transition-[width] duration-[var(--motion-switch)] ease-[var(--ease-out)]"
          style={{ width: `${pct}%`, background: fillBg, boxShadow: pct > 0 ? glow : undefined }}
        >
          {pct > 0 && pct < 100 && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 right-0 h-full w-3 -translate-y-1/2 rounded-full"
              style={{ background: end, boxShadow: glow }}
            />
          )}
        </div>
      )}
    </div>
  );
};
