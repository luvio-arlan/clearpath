import type React from "react";

interface GaugeRingProps {
  value: number | null;
  label: string;
  sublabel?: string;
  size?: number;
  /** true：数值越高越好（健康分、合规分）。false：数值越高越差（占用率）。 */
  invertColor?: boolean;
  labelInside?: boolean;
  /** 读数后缀；缺省沿用旧约定（正向指标显示 %，invertColor 指标不显示）。 */
  unit?: string;
}

/** 非有限值（NaN / Infinity）按未测处理，不画成真实 0。 */
function normalizeValue(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, value));
}

function toneColor(score: number, higherIsBetter: boolean): string {
  const good = higherIsBetter ? score >= 85 : score < 70;
  const warn = higherIsBetter ? score >= 60 : score < 88;
  if (good) return "var(--state-ok)";
  if (warn) return "var(--state-warn)";
  return "var(--state-error)";
}

export const GaugeRing: React.FC<GaugeRingProps> = ({ value, label, sublabel, size = 86, invertColor = false, labelInside = false, unit }) => {
  const clamped = normalizeValue(value);
  const stroke = size <= 74 ? 5.5 : 6.5;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - ((clamped ?? 0) / 100) * circumference;
  const color = clamped === null ? "var(--sys-track)" : toneColor(clamped, invertColor);
  const suffix = unit ?? (invertColor ? "" : "%");
  const display = clamped === null ? "—" : Math.round(clamped);

  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
        <svg aria-hidden="true" width={size} height={size} className="-rotate-90">
          <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="var(--gauge-track)" strokeWidth={stroke} />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={color}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            style={{
              transition: "stroke-dashoffset var(--motion-enter) var(--ease-out), stroke var(--motion-switch) ease",
            }}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className={`font-mono-num font-semibold tracking-tight text-[var(--ink-primary)] ${size <= 74 ? "text-[15px]" : "text-[17px]"}`}>
            {display}
            {clamped !== null && suffix && <span className="text-[11px] font-normal text-[var(--ink-muted)]">{suffix}</span>}
          </span>
          {labelInside && <span className="text-[11px] leading-tight text-[var(--ink-muted)]">{label}</span>}
        </div>
      </div>
      {(!labelInside || sublabel) && (
        <div className="text-center leading-tight">
          {!labelInside && <div className="text-[11.5px] font-medium text-[var(--ink-secondary)]">{label}</div>}
          {sublabel && <div className="mt-0.5 font-mono-num text-[11px] text-[var(--ink-muted)]">{sublabel}</div>}
        </div>
      )}
    </div>
  );
};
