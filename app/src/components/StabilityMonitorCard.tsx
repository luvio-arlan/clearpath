import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, ShieldCheck, Terminal } from "lucide-react";
import type {
  NodeConfig,
  StabilityIncident,
  StabilityRange,
  StabilityReport,
  StabilitySlot,
  StabilityUpdateEvent,
  TelemetrySnapshot,
} from "../types/telemetry";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { useVisibleInterval } from "../hooks/useVisibleInterval";
import {
  describeIncidentBadge,
  describeNodeState,
  formatDurationMs,
  formatIncidentWindow,
  formatStabilityTime,
  formatUptimePct,
  keepReportAfterFailure,
} from "../lib/stability";
import { StatusBadge } from "./StatusBadge";
import { StabilityChart } from "./charts/StabilityChart";
import { reportError } from "../lib/report";

interface StabilityMonitorCardProps {
  node: NodeConfig;
  snapshot: TelemetrySnapshot | null;
}

const RANGES: Array<{ key: StabilityRange; label: string }> = [
  { key: "24h", label: "24 小时" },
  { key: "7d", label: "7 天" },
  { key: "30d", label: "30 天" },
  { key: "all", label: "全部历史" },
];

function slotBarColor(slot: StabilitySlot): string {
  if (!slot.observed) return "carrier-slot-empty";
  if (slot.state === "offline" || slot.outageCount > 0) return "bg-rose-500";
  if (slot.state === "degraded") return "bg-amber-400";
  return "bg-emerald-500/85";
}

function uptimeTone(pct?: number | null): string {
  if (pct == null) return "text-zinc-300";
  if (pct >= 99.5) return "text-emerald-300";
  if (pct >= 95) return "text-amber-300";
  return "text-rose-300";
}

function incidentPillClass(tone: "rose" | "amber" | "emerald" | "zinc"): string {
  if (tone === "rose") return "border-rose-500/30 bg-rose-500/12 text-rose-300";
  if (tone === "amber") return "border-amber-500/30 bg-amber-500/12 text-amber-300";
  if (tone === "emerald") return "border-emerald-500/30 bg-emerald-500/12 text-emerald-300";
  return "border-hairline bg-fill text-zinc-300";
}

export const StabilityMonitorCard: React.FC<StabilityMonitorCardProps> = React.memo(({
  node,
  snapshot,
}) => {
  const [range, setRange] = useState<StabilityRange>("24h");
  const [report, setReport] = useState<StabilityReport | null>(null);
  const [logsExpanded, setLogsExpanded] = useState(false);
  const [openLogIds, setOpenLogIds] = useState<Record<string, boolean>>({});
  const requestSeq = React.useRef(0);

  const loadReport = useCallback(async (targetId: string, targetRange: StabilityRange) => {
    const seq = ++requestSeq.current;
    if (!isTauriRuntime()) {
      const { buildPreviewStabilityReport } = await import("../lib/preview");
      if (seq === requestSeq.current) setReport(buildPreviewStabilityReport(targetId, targetRange));
      return;
    }
    try {
      const next = await api.getStabilityReport(targetId, targetRange);
      if (seq === requestSeq.current) setReport(next);
    } catch (err) {
      reportError("stability.load-report")(err);
      if (seq === requestSeq.current) setReport((prev) => keepReportAfterFailure(prev, targetId, targetRange));
    }
  }, []);

  useEffect(() => {
    void loadReport(node.id, range);
  }, [node.id, range, loadReport]);
  useVisibleInterval(() => void loadReport(node.id, range), 30_000);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    subscribeEvent<StabilityUpdateEvent>("cockpit://stability-updated", (ev) => {
      if (!active || ev.nodeId !== node.id) return;
      void loadReport(node.id, range);
    })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(reportError("stability.subscribe"));
    return () => {
      active = false;
      unlisten?.();
    };
  }, [node.id, range, loadReport]);

  const activeReport = report?.nodeId === node.id ? report : null;
  const hasOngoing = activeReport?.incidents.some((inc) => inc.status === "ongoing") ?? false;
  useEffect(() => {
    if (hasOngoing) setLogsExpanded(true);
  }, [hasOngoing]);

  const liveState =
    snapshot && snapshot.nodeId === node.id && snapshot.nodeState
      ? snapshot.nodeState
      : activeReport?.currentState ?? "online";
  const stateMeta = describeNodeState(liveState);
  const summary = activeReport?.summary;
  const incidents = activeReport?.incidents ?? [];
  const latestIncident = incidents[0] ?? null;

  const toggleSnippet = (id: string) => {
    setOpenLogIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="glass-card rounded-2xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            节点稳定性
          </div>
          <StatusBadge status={stateMeta.badgeStatus} label={stateMeta.label} />
          {activeReport?.observedSince != null && range === "all" && (
            <span className="shrink-0 whitespace-nowrap font-mono-num text-[11px] text-zinc-500">
              始于 {formatStabilityTime(activeReport.observedSince, "all")}
            </span>
          )}
        </div>

        <div className="flex items-center gap-0.5 rounded-xl border border-hairline bg-well p-0.5 text-[11px]">
          {RANGES.map((item) => (
            <button
              key={item.key}
              onClick={() => setRange(item.key)}
              className={`shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1 font-medium transition ${
                range === item.key
                  ? "bg-thumb text-zinc-100"
                  : "text-zinc-500 hover:text-zinc-300"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="rounded-xl border border-hairline bg-well px-3.5 py-2.5">
          <div className="text-[11px] text-zinc-400">可用率 (Uptime)</div>
          <div className={`mt-1 font-mono-num text-[22px] font-semibold leading-none ${uptimeTone(summary?.uptimePct)}`}>
            {formatUptimePct(summary?.uptimePct)}
          </div>
          <div className="mt-1.5 font-mono-num text-[11px] text-zinc-500">
            有效观测 {formatDurationMs(summary?.observedMs ?? 0)}
          </div>
        </div>

        <div className="rounded-xl border border-hairline bg-well px-3.5 py-2.5">
          <div className="text-[11px] text-zinc-400">累计断线</div>
          <div
            className={`mt-1 font-mono-num text-[22px] font-semibold leading-none ${
              (summary?.outageCount ?? 0) > 0 ? "text-rose-300" : "text-emerald-300"
            }`}
          >
            {summary?.outageCount ?? 0}
            <span className="ml-1 text-[12px] font-normal text-zinc-400">次</span>
          </div>
          <div className="mt-1.5 font-mono-num text-[11px] text-zinc-500">
            {(summary?.degradedCount ?? 0) > 0 ? `另含降级 ${summary?.degradedCount} 次` : "无降级告警"}
          </div>
        </div>

        <div className="rounded-xl border border-hairline bg-well px-3.5 py-2.5">
          <div className="text-[11px] text-zinc-400">累计离线时长</div>
          <div
            className={`mt-1 font-mono-num text-[22px] font-semibold leading-none ${
              (summary?.totalOfflineMs ?? 0) > 0 ? "text-amber-300" : "text-zinc-100"
            }`}
          >
            {formatDurationMs(summary?.totalOfflineMs ?? 0)}
          </div>
          <div className="mt-1.5 font-mono-num text-[11px] text-zinc-500">
            已自动排除休眠与离线
          </div>
        </div>

        <div className="rounded-xl border border-hairline bg-well px-3.5 py-2.5">
          <div className="text-[11px] text-zinc-400">最长连续在线</div>
          <div className="mt-1 font-mono-num text-[22px] font-semibold leading-none text-zinc-100">
            {formatDurationMs(summary?.longestOnlineMs ?? 0)}
          </div>
          <div className="mt-1.5 font-mono-num text-[11px] text-zinc-500">
            当前区间无断线跨度
          </div>
        </div>
      </div>

      <div className="mt-4">
        <div className="mb-1.5 flex items-center justify-between text-[11px] text-zinc-400">
          <span>状态分段条</span>
          <div className="flex items-center gap-3 text-[11px] text-zinc-500">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />正常
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-amber-400" />降级
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-rose-500" />断线
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full carrier-slot-empty" />未观测
            </span>
          </div>
        </div>
        <div className="flex items-center gap-[3px]">
          {(activeReport?.statusBars ?? []).map((slot, idx) => {
            const label = !slot.observed
              ? "未观测（应用未运行或系统休眠）"
              : slot.state === "offline" || slot.outageCount > 0
                ? `断线 · 可用率 ${formatUptimePct(slot.uptimePct)} · 离线 ${formatDurationMs(slot.offlineMs)}`
                : slot.state === "degraded"
                  ? `降级 · 可用率 ${formatUptimePct(slot.uptimePct)} · 延迟 ${slot.avgRttMs != null ? `${Math.round(slot.avgRttMs)}ms` : "--"}`
                  : `正常 · 延迟 ${slot.avgRttMs != null ? `${Math.round(slot.avgRttMs)}ms` : "--"}`;
            return (
              <div
                key={`${slot.startTs}-${idx}`}
                title={`${formatStabilityTime(slot.startTs, range)} ~ ${formatStabilityTime(slot.endTs, range)}\n${label}`}
                className={`h-5 flex-1 rounded-[3px] transition-transform duration-150 hover:scale-y-110 ${slotBarColor(slot)}`}
              />
            );
          })}
        </div>
      </div>

      <div className="mt-4">
        <StabilityChart data={activeReport?.curve ?? []} range={range} height={142} />
      </div>

      <div className="mt-4 border-t border-hairline pt-3">
        <button
          onClick={() => setLogsExpanded((prev) => !prev)}
          className="flex w-full items-center justify-between gap-2 rounded-xl border border-hairline bg-well px-3 py-2 text-left transition hover:bg-well"
        >
          <div className="flex min-w-0 items-center gap-2 text-[12px] font-medium text-zinc-200">
            {logsExpanded ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            )}
            <AlertTriangle
              className={`h-3.5 w-3.5 shrink-0 ${
                incidents.length > 0 ? "text-amber-400" : "text-emerald-400"
              }`}
            />
            <span className="shrink-0 whitespace-nowrap">断线与异常事件日志</span>
            <span className="shrink-0 whitespace-nowrap rounded-full border border-hairline bg-fill px-2 py-0.5 font-mono-num text-[11px] text-zinc-300">
              {incidents.length} 条
            </span>
          </div>
          <span className="truncate font-mono-num text-[11px] text-zinc-400">
            {latestIncident
              ? `最近：${formatIncidentWindow(latestIncident.startedAt, latestIncident.endedAt)} · ${formatDurationMs(latestIncident.durationMs)}`
              : (summary?.outageCount ?? 0) > 0
                ? "含历史聚合断线统计，暂无逐条事件详情"
                : "当前时间段运行平稳，无断线记录"}
          </span>
        </button>

        {logsExpanded && (
          <div className="mt-2.5 space-y-2">
            {incidents.length === 0 ? (
              <div className="rounded-xl border border-dashed border-hairline bg-well px-4 py-5 text-center text-[12px] text-zinc-400">
                {(summary?.outageCount ?? 0) > 0
                  ? "当前时间范围仅保留历史聚合断线统计，未记录逐条事件详情"
                  : "当前时间范围内未记录到节点断线或持续降级事件"}
              </div>
            ) : (
              incidents.slice(0, 30).map((inc: StabilityIncident) => {
                const badge = describeIncidentBadge(inc.status, inc.kind);
                const snippetOpen = Boolean(openLogIds[inc.id]);
                return (
                  <div
                    key={inc.id}
                    className="rounded-xl border border-hairline bg-well px-3.5 py-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${incidentPillClass(badge.tone)}`}
                        >
                          {badge.label}
                        </span>
                        <span className="text-[12px] font-medium text-zinc-100">
                          {inc.reasonSummary}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 font-mono-num text-[11px] text-zinc-400">
                        <span>{formatIncidentWindow(inc.startedAt, inc.endedAt)}</span>
                        <span className="font-semibold text-zinc-200">
                          持续 {formatDurationMs(inc.durationMs)}
                        </span>
                      </div>
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                      <span className="font-mono-num">
                        连续异常探测 {inc.failedProbes} 次
                        {(inc.sleepExcludedMs ?? 0) > 0
                          ? ` · 已排除休眠 ${formatDurationMs(inc.sleepExcludedMs ?? 0)}`
                          : ""}
                      </span>
                      {inc.logSnippets.length > 0 && (
                        <button
                          onClick={() => toggleSnippet(inc.id)}
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] font-medium text-sky-300 hover:underline"
                        >
                          <Terminal className="h-3 w-3" />
                          {snippetOpen ? "收起脱敏日志" : `查看日志 (${inc.logSnippets.length})`}
                        </button>
                      )}
                    </div>

                    {snippetOpen && inc.logSnippets.length > 0 && (
                      <div className="mt-2 space-y-1 rounded-lg border border-hairline bg-well px-2.5 py-2 font-mono-num text-[11px] text-zinc-300">
                        {inc.logSnippets.map((line, i) => (
                          <div key={i} className="break-all leading-relaxed">
                            {line}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
});
