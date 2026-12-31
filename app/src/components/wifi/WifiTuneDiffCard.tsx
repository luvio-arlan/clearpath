import type React from "react";
import { ArrowRight, Check, CheckCircle2, ShieldCheck, XCircle } from "lucide-react";
import type { LocalWifiReport, WifiQuickFixResult } from "../../types/telemetry";

interface WifiTuneDiffCardProps {
  lastFix: WifiQuickFixResult;
  report: LocalWifiReport | null;
  prevReport: LocalWifiReport | null;
}

export const WifiTuneDiffCard: React.FC<WifiTuneDiffCardProps> = ({ lastFix, report, prevReport }) => {
  const comparable = (report?.bufferbloat?.rpm != null) === (prevReport?.bufferbloat?.rpm != null);
  const gwHop = report?.hops.find((h) => h.key === "gateway");
  const prevGwHop = prevReport?.hops.find((h) => h.key === "gateway");
  return (
    <div className="glass-card rounded-2xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
          <ShieldCheck className={`h-4 w-4 ${lastFix.ok ? "text-emerald-400" : "text-amber-400"}`} />
          调优结果（{!lastFix.ok ? "部分操作未完成" : lastFix.tunIntact ? "检测到 TUN" : "未检测到 TUN"}）
        </div>
        {prevReport && report && (
          <div className="flex flex-wrap items-center gap-2 font-mono-num text-[11.5px]">
            {comparable && prevReport.score != null && report.score != null ? (
              <span className="rounded-lg border border-hairline bg-well px-2.5 py-0.5 text-zinc-300">
                评分 {prevReport.score} <ArrowRight className="inline h-3 w-3" /> <strong className="text-zinc-100">{report.score}</strong>
              </span>
            ) : (
              <span className="text-zinc-400">{comparable ? "评分样本不足" : "前后测速项目不同，暂不比较评分"}</span>
            )}
            <span className="rounded-lg border border-hairline bg-well px-2.5 py-0.5 text-zinc-300">
              {prevReport.radio.band === "unknown" ? "—" : prevReport.radio.band} <ArrowRight className="inline h-3 w-3" />{" "}
              <strong className="text-zinc-100">{report.radio.band === "unknown" ? "—" : report.radio.band}</strong>
            </span>
            {prevGwHop?.avgMs != null && gwHop?.avgMs != null && (
              <span className="rounded-lg border border-hairline bg-well px-2.5 py-0.5 text-zinc-300">
                网关 {prevGwHop.avgMs}ms <ArrowRight className="inline h-3 w-3" /> <strong className="text-sky-300">{gwHop.avgMs}ms</strong>
              </span>
            )}
          </div>
        )}
      </div>

      <div className="mt-2.5 grid grid-cols-2 gap-2">
        {lastFix.steps.map((s) => (
          <div key={s.title} className="flex items-start gap-2 rounded-xl border border-hairline bg-well px-3 py-2 text-[12px]">
            {s.status === "applied" ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
            ) : s.status === "failed" ? (
              <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
            ) : (
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400" />
            )}
            <div className="min-w-0 break-words">
              <div className="font-medium text-zinc-200">{s.title}</div>
              <p className={`mt-1 text-[11.5px] leading-relaxed ${s.status === "failed" ? "text-rose-300" : "text-zinc-400"}`}>
                {s.status === "skipped" ? "已跳过 · " : s.status === "failed" ? "未完成 · " : ""}
                {s.detail}
              </p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
