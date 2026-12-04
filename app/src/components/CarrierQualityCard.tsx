import React from "react";
import { Activity, RefreshCw } from "lucide-react";
import type { CarrierLineMetrics, CarrierQualitySnapshot, CarrierSample } from "../types/telemetry";

interface CarrierQualityCardProps {
  activeNodeId?: string;
  quality: CarrierQualitySnapshot | null;
  isProbing: boolean;
  onProbe: () => void;
  compact?: boolean;
}

const SLOTS = 24;

const FALLBACK_CARRIERS: CarrierLineMetrics[] = [
  { key: "ct", label: "电信", target: "202.96.209.133", latestRttMs: null, lossPct: 0, samples: [] },
  { key: "cu", label: "联通", target: "119.6.6.6", latestRttMs: null, lossPct: 0, samples: [] },
  { key: "cm", label: "移动", target: "211.136.112.50", latestRttMs: null, lossPct: 0, samples: [] },
];

function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

function rttBarColor(rttMs: number | null | undefined, lossPct: number): string {
  if (rttMs == null || lossPct >= 100) return "bg-rose-500";
  if (rttMs <= 145) return "bg-emerald-500/90";
  if (rttMs <= 215) return "bg-lime-500/85";
  if (rttMs <= 280) return "bg-amber-400";
  return "bg-orange-500";
}

function rttDotColor(rttMs: number | null | undefined): string {
  if (rttMs == null) return "bg-zinc-500/50";
  if (rttMs <= 145) return "bg-emerald-400";
  if (rttMs <= 215) return "bg-lime-500";
  if (rttMs <= 280) return "bg-amber-400";
  return "bg-rose-400";
}

function rttTextColor(rttMs: number | null | undefined): string {
  if (rttMs == null) return "text-zinc-500";
  if (rttMs <= 145) return "text-emerald-400";
  if (rttMs <= 215) return "text-lime-400";
  if (rttMs <= 280) return "text-amber-400";
  return "text-rose-400";
}

function lossBarColor(lossPct: number): string {
  if (lossPct <= 0) return "bg-emerald-500/55";
  if (lossPct < 15) return "bg-amber-400";
  if (lossPct < 50) return "bg-rose-500";
  return "bg-rose-600";
}

function lossTextColor(lossPct: number): string {
  if (lossPct <= 0) return "text-emerald-400";
  if (lossPct < 5) return "text-amber-400";
  return "text-rose-400";
}

function buildPaddedSlots(samples: CarrierSample[]): Array<CarrierSample | null> {
  const trimmed = samples.slice(-SLOTS);
  const pad = Math.max(0, SLOTS - trimmed.length);
  return [...Array<CarrierSample | null>(pad).fill(null), ...trimmed];
}

export const CarrierQualityCard: React.FC<CarrierQualityCardProps> = React.memo(
  ({ activeNodeId, quality, isProbing, onProbe, compact = false }) => {
    const matchedQuality =
      quality && (!activeNodeId || quality.nodeId === activeNodeId) ? quality : null;
    const carriers =
      matchedQuality && matchedQuality.carriers.length > 0
        ? matchedQuality.carriers
        : FALLBACK_CARRIERS;

    return (
      <div className={`glass-card glass-card-hover rounded-2xl ${compact ? "px-4 py-3.5" : "p-5"}`}>
        <div className={`${compact ? "mb-2" : "mb-3.5"} flex flex-wrap items-center justify-between gap-2`}>
          <div className="flex items-center gap-2.5">
            <div className="flex items-center gap-2 text-[12.5px] font-semibold tracking-tight text-zinc-100">
              <Activity className="h-3.5 w-3.5 text-emerald-400" />
              三网回程质量
            </div>
            {matchedQuality?.updatedAt ? (
              <span className="shrink-0 whitespace-nowrap rounded-full border border-white/8 bg-white/[0.04] px-2 py-0.5 font-mono-num text-[10px] text-zinc-500">
                更新于 {formatClock(matchedQuality.updatedAt)}
              </span>
            ) : null}
          </div>

          <button
            onClick={onProbe}
            disabled={isProbing}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/10 bg-white/6 px-2.5 py-1 text-[11px] font-medium text-zinc-200 transition hover:bg-white/12 disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 text-emerald-400 ${isProbing ? "animate-spin" : ""}`} />
            {isProbing ? "探测中..." : "立即测三网"}
          </button>
        </div>

        {/* Single clean column header strip */}
        <div className="mb-1.5 hidden grid-cols-2 gap-5 text-[10px] font-medium tracking-wide text-zinc-500 sm:grid">
          <div className="flex items-center justify-between">
            <span>运营商 · 回程延迟</span>
            <span className="font-mono-num opacity-80">近 {SLOTS} 次采样</span>
          </div>
          <div className="flex items-center justify-between border-l border-white/6 pl-5">
            <span>链路稳定性</span>
            <span>丢包率</span>
          </div>
        </div>

        <div className={compact ? "space-y-1.5" : "space-y-2.5"}>
          {carriers.map((line, lineIdx) => {
            const slots = buildPaddedSlots(line.samples);
            const hasSamples = line.samples.length > 0;
            const stabilityText = !hasSamples
              ? "等待采样"
              : line.lossPct <= 0
                ? "零丢包"
                : line.lossPct < 5
                  ? "轻微波动"
                  : "存在丢包";
            return (
              <div
                key={line.key}
                className={`grid grid-cols-1 gap-2.5 sm:grid-cols-2 sm:gap-5 ${
                  lineIdx > 0 ? "border-t border-white/6 pt-2" : ""
                }`}
              >
                {/* Left: Latency Capsule Bar */}
                <div>
                  <div className={compact ? "mb-1 flex items-baseline justify-between gap-2" : "mb-1.5 flex items-baseline justify-between gap-2"}>
                    <div className="flex min-w-0 items-center gap-2">
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${rttDotColor(line.latestRttMs)}`} />
                      <span className="shrink-0 whitespace-nowrap text-[12px] font-semibold text-zinc-100">
                        {line.label}
                      </span>
                      <span className="truncate font-mono-num text-[10px] text-zinc-500">
                        {line.target}
                      </span>
                    </div>
                    <div className="shrink-0 whitespace-nowrap font-mono-num text-[12.5px] font-semibold">
                      {line.latestRttMs != null ? (
                        <>
                          <span className={rttTextColor(line.latestRttMs)}>
                            {Math.round(line.latestRttMs)}
                          </span>
                          <span className="ml-0.5 text-[10px] font-normal text-zinc-500">
                            ms
                          </span>
                        </>
                      ) : (
                        <span className="text-zinc-500">-- ms</span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-[3px]">
                    {slots.map((sample, idx) => (
                      <div
                        key={`rtt-${line.key}-${idx}`}
                        title={
                          sample
                            ? `${line.label} · ${formatClock(sample.ts)} · ${
                                sample.rttMs != null ? `${Math.round(sample.rttMs)} ms` : "超时"
                              } · 丢包 ${sample.lossPct.toFixed(1)}%`
                            : "等待采样"
                        }
                        className={`${compact ? "h-2" : "h-2.5"} flex-1 rounded-full transition-transform duration-150 hover:scale-y-125 ${
                          sample
                            ? rttBarColor(sample.rttMs, sample.lossPct)
                            : "carrier-slot-empty"
                        }`}
                      />
                    ))}
                  </div>
                </div>

                {/* Right: Loss Rate Capsule Bar */}
                <div className="border-white/6 sm:border-l sm:pl-5">
                  <div className={compact ? "mb-1 flex items-baseline justify-between gap-2" : "mb-1.5 flex items-baseline justify-between gap-2"}>
                    <span className="shrink-0 whitespace-nowrap text-[10.5px] text-zinc-500">
                      {stabilityText}
                    </span>
                    <div className="shrink-0 whitespace-nowrap font-mono-num text-[12.5px] font-semibold">
                      <span className={lossTextColor(line.lossPct)}>
                        {line.lossPct.toFixed(1)}
                      </span>
                      <span className="ml-0.5 text-[10px] font-normal text-zinc-500">
                        %
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-[3px]">
                    {slots.map((sample, idx) => (
                      <div
                        key={`loss-${line.key}-${idx}`}
                        title={
                          sample
                            ? `${line.label} · ${formatClock(sample.ts)} · 丢包 ${sample.lossPct.toFixed(1)}%`
                            : "等待采样"
                        }
                        className={`${compact ? "h-2" : "h-2.5"} flex-1 rounded-full transition-transform duration-150 hover:scale-y-125 ${
                          sample ? lossBarColor(sample.lossPct) : "carrier-slot-empty"
                        }`}
                      />
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {matchedQuality?.error ? (
          <div className="mt-3 rounded-xl border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-300">
            最近一次三网探测提示：{matchedQuality.error}
          </div>
        ) : null}
      </div>
    );
  }
);
