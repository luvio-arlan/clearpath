import React from "react";
import { RefreshCw, Wifi, Zap } from "lucide-react";

interface WifiEmptyStateProps {
  busy: boolean;
  isRunningDiag: boolean;
  onRunDiag: (deep: boolean) => void;
}

/** Minimal first-run empty state shown before any Wi-Fi report exists. */
export const WifiEmptyState: React.FC<WifiEmptyStateProps> = ({
  busy,
  isRunningDiag,
  onRunDiag,
}) => (
  <div className="glass-card rounded-2xl px-8 py-14 text-center">
    <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-emerald-500/25 bg-emerald-500/10">
      <Wifi className="h-6 w-6 text-emerald-400" />
    </div>

    <h4 className="mt-5 text-[18px] font-semibold tracking-tight text-zinc-100">
      本地 Wi-Fi 射频与链路诊断
    </h4>
    <p className="mx-auto mt-2 max-w-[440px] text-[12.5px] leading-relaxed text-zinc-400">
      检测频段信道、5GHz 邻频干扰与网关延迟，仅提供可安全落地的本机调优。
    </p>

    <div className="mt-7 flex flex-wrap items-center justify-center gap-2.5">
      <button
        onClick={() => onRunDiag(false)}
        disabled={busy}
        className="inline-flex items-center gap-2 whitespace-nowrap rounded-xl bg-emerald-500 px-5 py-2.5 text-[12.5px] font-semibold text-zinc-950 shadow-sm transition hover:bg-emerald-400 disabled:opacity-50"
      >
        <RefreshCw className={`h-3.5 w-3.5 ${isRunningDiag ? "animate-spin" : ""}`} />
        {isRunningDiag ? "体检中..." : "开始快速体检"}
      </button>
      <button
        onClick={() => onRunDiag(true)}
        disabled={busy}
        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/10 bg-white/6 px-4 py-2.5 text-[12.5px] font-medium text-zinc-200 transition hover:bg-white/12 disabled:opacity-50"
      >
        <Zap className="h-3.5 w-3.5 text-amber-400" />
        深度 RPM 测速
      </button>
    </div>

    <div className="mt-6 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11.5px] text-zinc-500">
      <span>频段与信道</span>
      <span>·</span>
      <span>网关与跳点延迟</span>
      <span>·</span>
      <span>5GHz 邻频拥堵</span>
      <span>·</span>
      <span>约 6 秒出结果</span>
    </div>
  </div>
);
