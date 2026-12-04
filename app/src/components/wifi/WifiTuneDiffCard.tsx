import React from "react";
import { ArrowRight, Check, CheckCircle2, ShieldCheck, XCircle } from "lucide-react";
import type { LocalWifiReport, WifiQuickFixResult } from "../../types/telemetry";

interface WifiTuneDiffCardProps {
  lastFix: WifiQuickFixResult;
  report: LocalWifiReport | null;
  prevReport: LocalWifiReport | null;
}

/** Before/after diff shown after a one-click auto-tune run. */
export const WifiTuneDiffCard: React.FC<WifiTuneDiffCardProps> = ({ lastFix, report, prevReport }) => {
  const gwHop = report?.hops.find((h) => h.key === "gateway");
  const prevGwHop = prevReport?.hops.find((h) => h.key === "gateway");
  return (
    <div className="glass-card rounded-2xl border-emerald-500/25 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
          <ShieldCheck className="h-4 w-4 text-emerald-400" />
          调优结果（{lastFix.tunIntact ? "TUN 完好" : "已完成"}）
        </div>
        {prevReport && report && (
          <div className="flex flex-wrap items-center gap-2 font-mono-num text-[11.5px]">
            <span className="rounded-lg border border-white/8 bg-black/25 px-2.5 py-0.5 text-zinc-300">
              评分 {prevReport.score} <ArrowRight className="inline h-3 w-3 text-emerald-400" />{" "}
              <strong className="text-emerald-300">{report.score}</strong>
            </span>
            <span className="rounded-lg border border-white/8 bg-black/25 px-2.5 py-0.5 text-zinc-300">
              {prevReport.radio.band} <ArrowRight className="inline h-3 w-3 text-emerald-400" />{" "}
              <strong className="text-emerald-300">{report.radio.band}</strong>
            </span>
            {prevGwHop?.avgMs != null && gwHop?.avgMs != null && (
              <span className="rounded-lg border border-white/8 bg-black/25 px-2.5 py-0.5 text-zinc-300">
                网关 {prevGwHop.avgMs}ms <ArrowRight className="inline h-3 w-3 text-emerald-400" />{" "}
                <strong className="text-sky-300">{gwHop.avgMs}ms</strong>
              </span>
            )}
          </div>
        )}
      </div>

      <div className="mt-2.5 grid grid-cols-2 gap-2">
        {lastFix.steps.map((s) => (
          <div
            key={s.title}
            className="flex items-center gap-2 rounded-xl border border-white/6 bg-black/25 px-3 py-2 text-[12px]"
            title={s.detail}
          >
            {s.status === "applied" ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            ) : s.status === "failed" ? (
              <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
            ) : (
              <Check className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            )}
            <span className="truncate font-medium text-zinc-200">{s.title}</span>
          </div>
        ))}
      </div>
    </div>
  );
};
