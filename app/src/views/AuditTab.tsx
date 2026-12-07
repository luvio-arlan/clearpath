import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Loader2,
  CircleMinus,
  RefreshCw,
  Shield,
  Terminal,
  XCircle,
} from "lucide-react";
import type {
  AuditReport,
  IpCareReport,
  LocalWifiReport,
  NodeConfig,
  TelemetrySnapshot,
} from "../types/telemetry";
import { GaugeRing } from "../components/GaugeRing";
import { AiMark } from "../components/AiBrandIcon";
import { auditOutcome, buildAiRepairPrompt, partitionAudit, summarizeAudit } from "../lib/diagnostic";
import { useTransientFlag } from "../hooks/useTransientFlag";
import { copyText } from "../lib/clipboard";
import { api, isTauriRuntime } from "../lib/tauri";
import { formatCheckedAt } from "../lib/format";

interface AuditTabProps {
  node: NodeConfig;
  snapshot: TelemetrySnapshot | null;
  report: AuditReport | null;
  wifiReport: LocalWifiReport | null;
  ipCareReport?: IpCareReport | null;
  isAuditing: boolean;
  onRunAudit: () => void;
  onToast: (msg: string) => void;
}

export const AuditTab: React.FC<AuditTabProps> = ({
  node,
  snapshot,
  report,
  wifiReport,
  ipCareReport,
  isAuditing,
  onRunAudit,
  onToast,
}) => {
  const [copiedPrompt, flashCopiedPrompt] = useTransientFlag(2000, node.id);
  const copyRequest = useRef(0);
  const [nowTick, setNowTick] = useState(() => Date.now());

  useLayoutEffect(() => () => { copyRequest.current++; }, [node.id]);

  useEffect(() => {
    if (!report?.checkedAt) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [report?.checkedAt]);

  const checkedTime = formatCheckedAt(report?.checkedAt, new Date(nowTick));
  const { checked, passed, unknown, score } = summarizeAudit(report);
  const auditGroups = partitionAudit(report?.items ?? []);

  const handleCopyRepair = async () => {
    const request = ++copyRequest.current;
    const [logs, stability] = isTauriRuntime()
      ? await Promise.all([
          api.getRecentLogs(60).catch(() => []),
          api.getStabilityReport(node.id, "7d").catch(() => null),
        ])
      : [[], null];
    if (request !== copyRequest.current) return;
    const prompt = buildAiRepairPrompt(node, snapshot, report, wifiReport, ipCareReport, logs, stability);
    const copied = await copyText(prompt);
    if (request !== copyRequest.current) return;
    if (!copied) {
      onToast("复制失败，请先点击窗口后重试");
      return;
    }
    flashCopiedPrompt();
    onToast("已复制脱敏诊断包");
  };

  return (
    <div className="space-y-4">
      <div className="glass-card flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5">
        <div className="flex items-center gap-4">
          <GaugeRing
            value={score}
            label="内核合规分"
            size={84}
            invertColor
          />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[15px] font-semibold text-zinc-100">
                内核合规体检
              </h3>
              {checked > 0 && (
                <span
                  className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 font-mono-num text-[11px] font-medium ${
                    passed === checked
                      ? "border-emerald-500/30 bg-emerald-500/12 text-emerald-300"
                      : "border-amber-500/30 bg-amber-500/12 text-amber-300"
                  }`}
                >
                  {passed}/{checked} 通过
                </span>
              )}
              {unknown > 0 && <span className="shrink-0 whitespace-nowrap text-xs text-zinc-400">{unknown} 项未核验</span>}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {isAuditing && (
                <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-sky-500/25 bg-sky-500/10 px-2.5 py-0.5 text-[11px] text-sky-300">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  {report ? "正在重新检测..." : "正在自动首次检测..."}
                </span>
              )}
              {checkedTime && (
                <span
                  title={`检测时间：${checkedTime.full}`}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-white/10 bg-black/30 px-2.5 py-0.5 font-mono-num text-[11px] text-zinc-300"
                >
                  <Clock className="h-3 w-3 text-zinc-400" />
                  上次检测 {checkedTime.label} · {checkedTime.relative}
                </span>
              )}
              {report?.fail2banBannedTotal != null && (
                <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-0.5 font-mono-num text-[11px] text-emerald-300">
                  <Shield className="h-3 w-3" />
                  Fail2ban 拦截 {report.fail2banBannedTotal} 次 · 封禁{" "}
                  {report.fail2banBannedCurrent ?? 0} IP
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            onClick={handleCopyRepair}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/10 bg-white/6 px-3.5 py-2 text-[12px] font-medium text-zinc-200 transition hover:bg-white/12"
          >
            {copiedPrompt ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <AiMark className="text-sky-400" />
            )}
            {copiedPrompt ? "已复制" : "复制诊断包"}
          </button>

          <button
            onClick={onRunAudit}
            disabled={isAuditing}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500 px-4 py-2 text-[12px] font-medium text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isAuditing ? "animate-spin" : ""}`} />
            {isAuditing ? "检测中..." : report ? "再次检测" : "开始检测"}
          </button>
        </div>
      </div>

      {report?.error && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-amber-500/25 bg-amber-500/10 p-4 text-[12px] text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div>
            <div className="font-medium">SSH 深度体检未完成</div>
            <div className="mt-1 font-mono-num text-[11.5px] text-amber-200/80">{report.error}</div>
          </div>
        </div>
      )}

      {!report ? (
        <div className="glass-card rounded-2xl p-10 text-center">
          {isAuditing ? (
            <>
              <Loader2 className="mx-auto h-7 w-7 animate-spin text-emerald-400" />
              <p className="mt-3 text-[13px] text-zinc-300">正在自动执行首次内核合规体检…</p>
            </>
          ) : (
            <>
              <Terminal className="mx-auto h-7 w-7 text-zinc-500" />
              <p className="mt-3 text-[13px] text-zinc-300">尚未执行内核合规体检</p>
            </>
          )}
        </div>
      ) : (
        <>
          {auditGroups.attention.length > 0 && (
            <div className="grid grid-cols-2 gap-3">
              {auditGroups.attention.map((item) => {
                const failed = auditOutcome(item) === false;
                return (
                  <div
                    key={item.key}
                    className={`glass-card rounded-xl p-4 ${
                      failed ? "border-rose-500/35 bg-rose-500/[0.06]" : "border-white/8"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-[12.5px] font-medium text-zinc-100">{item.label}</span>
                      {failed ? (
                        <XCircle aria-label="未通过" className="h-4 w-4 shrink-0 text-rose-400" />
                      ) : (
                        <CircleMinus aria-label="未核验" className="h-4 w-4 shrink-0 text-zinc-400" />
                      )}
                    </div>
                    <div className="mt-2.5 font-mono-num text-[12px] text-zinc-200">
                      当前：{item.actual || "--"}
                    </div>
                    <div className="mt-0.5 font-mono-num text-[12px] text-zinc-500">
                      基线：{item.expected}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {auditGroups.passed.length > 0 && (
            <div className="glass-card rounded-2xl p-4">
              <div className="mb-3 flex items-center gap-2 text-[12px] text-zinc-400">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                已通过 {auditGroups.passed.length} 项
              </div>
              <div className="flex flex-wrap gap-2">
                {auditGroups.passed.map((item) => (
                  <span
                    key={item.key}
                    title={`当前：${item.actual || "--"}\n基线：${item.expected}`}
                    className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-emerald-500/20 bg-emerald-500/[0.07] px-2.5 py-1 text-[12px] text-zinc-200"
                  >
                    <Check className="h-3 w-3 text-emerald-400" />
                    {item.label}
                  </span>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
