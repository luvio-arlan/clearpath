import type React from "react";
import { useState } from "react";
import { ConfirmModal } from "../components/AnimatedModal";
import { Activity, AlertTriangle, ArrowUpCircle, Check, Gauge, Radio, RefreshCw, Sparkles, Wand2, Wifi, Wrench, Zap } from "lucide-react";
import type { LocalWifiReport, PlatformInfo, TelemetrySnapshot, WifiDiagProgress, WifiFixAction, WifiQuickFixResult } from "../types/telemetry";
import { GaugeRing } from "../components/GaugeRing";
import { AiMark } from "../components/AiBrandIcon";
import { WifiEmptyState } from "../components/wifi/WifiEmptyState";
import { WifiTuneDiffCard } from "../components/wifi/WifiTuneDiffCard";
import { buildWifiOptimizePrompt } from "../lib/diagnostic";
import { useTransientFlag } from "../hooks/useTransientFlag";
import { describeRttMethod, formatCheckedAt } from "../lib/format";
import { copyText } from "../lib/clipboard";

interface WifiDoctorTabProps {
  platformInfo: PlatformInfo;
  report: LocalWifiReport | null;
  prevReport: LocalWifiReport | null;
  progress: WifiDiagProgress | null;
  lastFix: WifiQuickFixResult | null;
  snapshot: TelemetrySnapshot | null;
  isRunningDiag: boolean;
  isRunningFix: boolean;
  onRunDiag: (includeSpeedTest: boolean) => void;
  onRunSafeFix: (action: WifiFixAction) => void;
  onToast: (msg: string) => void;
}

function RadioCards({ report }: { report: LocalWifiReport }) {
  const gwHop = report.hops.find((h) => h.key === "gateway");
  if (!report.radio.connected && !gwHop) return null;
  return (
    <div className="grid grid-cols-4 gap-3.5">
      <div className="glass-card glass-card-hover rounded-2xl p-3.5">
        <div className="flex items-center justify-between text-[11.5px] text-zinc-400">
          <span>频段信道</span>
          <span className="shrink-0 whitespace-nowrap rounded bg-fill px-1.5 py-0.5 font-mono-num text-[11px] text-zinc-300">
            {report.radio.channelWidthMhz ? `${report.radio.channelWidthMhz}MHz` : "--"}
          </span>
        </div>
        <div className="mt-2 flex items-baseline gap-1.5 font-mono-num">
          <span className={`text-[22px] font-semibold leading-none ${report.radio.connected ? "text-zinc-100" : "text-zinc-400"}`}>
            {report.radio.band === "unknown" ? "—" : report.radio.band}
          </span>
          <span className="text-[13px] font-medium text-zinc-300">CH {report.radio.channel ?? "--"}</span>
        </div>
      </div>

      <div className="glass-card glass-card-hover rounded-2xl p-3.5">
        <div className="flex items-center justify-between text-[11.5px] text-zinc-400">
          <span>信号 SNR</span>
          <Radio className="h-3.5 w-3.5 text-emerald-400" />
        </div>
        <div className="mt-2 flex items-baseline justify-between font-mono-num">
          <div className="flex items-baseline gap-1">
            <span className="text-[22px] font-semibold leading-none text-zinc-100">{report.radio.snrDb ?? "--"}</span>
            <span className="text-[12px] text-zinc-400">dB</span>
          </div>
          <span className="text-[11px] text-zinc-500">{report.radio.rssiDbm ?? "--"} dBm</span>
        </div>
      </div>

      <div className="glass-card glass-card-hover rounded-2xl p-3.5">
        <div className="flex items-center justify-between text-[11.5px] text-zinc-400">
          <span>协商速率</span>
          <span className="font-mono-num text-[11px] text-zinc-500">{report.radio.phyMode?.replace("802.11", "Wi-Fi ") ?? "--"}</span>
        </div>
        <div className="mt-2 flex items-baseline gap-1 font-mono-num">
          <span className="text-[22px] font-semibold leading-none text-sky-300">
            {report.radio.txRateMbps != null ? Math.round(report.radio.txRateMbps) : "--"}
          </span>
          <span className="text-[12px] text-zinc-400">Mbps</span>
        </div>
      </div>

      <div className="glass-card glass-card-hover rounded-2xl p-3.5">
        <div className="flex items-center justify-between text-[11.5px] text-zinc-400">
          <span>网关延迟</span>
          <span className="font-mono-num text-[11px] text-zinc-400">顺位 #{report.wifiServiceRank ?? "--"}</span>
        </div>
        <div className="mt-2 flex items-baseline justify-between font-mono-num">
          <div className="flex items-baseline gap-1">
            <span className="text-[22px] font-semibold leading-none text-zinc-100">{gwHop?.avgMs != null ? gwHop.avgMs : "--"}</span>
            <span className="text-[12px] text-zinc-400">ms</span>
          </div>
          <span className="text-[11px] text-zinc-500">±{gwHop?.jitterMs ?? "--"}ms</span>
        </div>
      </div>
    </div>
  );
}

function WifiHop({ hop, maxHopMs }: { hop: LocalWifiReport["hops"][number]; maxHopMs: number }) {
  const pct = hop.avgMs == null ? 0 : Math.max(5, Math.min(100, Math.round((hop.avgMs / maxHopMs) * 100)));
  const barColor = hop.key === "gateway" ? ((hop.jitterMs ?? 0) > 8 ? "bg-rose-400" : "bg-emerald-400") : hop.key === "cn_dns" ? "bg-sky-400" : "bg-indigo-400";
  return (
    <div className="rounded-xl border border-hairline bg-well px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[12.5px] font-medium text-zinc-100">{hop.label}</span>
          <span className="min-w-0 truncate font-mono-num text-[11px] text-zinc-500" title={hop.target}>
            {hop.target}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-3 whitespace-nowrap font-mono-num text-[12px]">
          <strong className="text-zinc-100">{hop.avgMs != null ? `${hop.avgMs}ms` : "--"}</strong>
          <span className={hop.jitterMs == null ? "text-zinc-400" : hop.jitterMs > 8 && hop.key === "gateway" ? "text-rose-300" : "text-emerald-300"}>
            {hop.jitterMs == null ? "未测得" : `±${hop.jitterMs}ms`}
          </span>
        </div>
      </div>
      {hop.sent > 0 && hop.received < hop.sent && (
        <div className="mt-1 text-[11.5px] text-amber-300">
          收到 {hop.received} / {hop.sent} 次响应
        </div>
      )}
      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-track">
        <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

const WIFI_CHANGES = {
  auto_tune_all: {
    title: "调整 Wi-Fi 连接",
    message: "会将 Wi-Fi 移到网络服务首位并清理 DNS 缓存。若当前连接 2.4 GHz，还会关闭并重新开启无线网卡，可能中断下载、会议和远程会话。",
    label: "开始调优",
  },
  prioritize_wifi: {
    title: "优先使用 Wi-Fi",
    message: "会将 Wi-Fi 移到网络服务首位。连接有线网络时，默认出口也可能切换到 Wi-Fi，正在使用的连接可能中断。",
    label: "调整顺序",
  },
  reconnect_5ghz: {
    title: "重新连接 Wi-Fi",
    message: "会短暂关闭并重新开启无线网卡，当前连接可能中断。系统将重新选择频段，无法保证接入 5 GHz。",
    label: "重新连接",
  },
};

const QUICK_STEPS = ["射频扫描", "网关与 TUN", "网关探测", "基准对照"];
const DEEP_STEPS = ["射频扫描", "网关与 TUN", "网关探测", "基准对照", "吞吐 RPM"];
const TUNE_STEPS = ["服务顺序", "频段检查", "DNS 缓存", "TUN 状态"];

function severityStyle(sev: string): string {
  switch (sev) {
    case "P0":
      return "border-rose-500/35 bg-rose-500/12 text-rose-300";
    case "P1":
      return "border-amber-500/35 bg-amber-500/12 text-amber-300";
    case "P2":
      return "border-sky-500/30 bg-sky-500/12 text-sky-300";
    default:
      return "border-emerald-500/30 bg-emerald-500/12 text-emerald-300";
  }
}

export const WifiDoctorTab: React.FC<WifiDoctorTabProps> = ({
  platformInfo,
  report,
  prevReport,
  progress,
  lastFix,
  snapshot,
  isRunningDiag,
  isRunningFix,
  onRunDiag,
  onRunSafeFix,
  onToast,
}) => {
  const [copiedPrompt, flashCopiedPrompt] = useTransientFlag(2000, snapshot?.nodeId);
  const busy = isRunningDiag || isRunningFix;
  const [pending, setPending] = useState<keyof typeof WIFI_CHANGES | null>(null);
  const change = pending ? WIFI_CHANGES[pending] : null;
  const askToChange = (trigger: HTMLButtonElement, action: keyof typeof WIFI_CHANGES) => {
    trigger.focus({ preventScroll: true });
    setPending(action);
  };

  const handleCopyPrompt = async () => {
    const prompt = buildWifiOptimizePrompt(report, snapshot, platformInfo.os);
    if (!(await copyText(prompt))) {
      onToast("复制失败，请先点击窗口后重试");
      return;
    }
    flashCopiedPrompt();
    onToast("已复制脱敏 Wi-Fi 诊断包");
  };

  const checkedTime = formatCheckedAt(report?.checkedAt);
  const maxNeighbors = Math.max(1, ...(report?.congestion5ghz.map((b) => b.neighborCount) ?? [1]));
  const rttMethod = describeRttMethod(snapshot?.rttMethod);
  const tunOnline = report?.tunActive ?? snapshot?.localShield.tunEnabled;
  const needsLocalTune = Boolean(report?.radio.connected && (report.radio.band === "2.4GHz" || (report.wifiServiceRank != null && report.wifiServiceRank > 1)));

  const showProgressBar = busy || Boolean(progress?.running);
  const progressPct = Math.max(8, Math.min(100, progress?.percent ?? 12));
  const stepNames = progress?.mode === "tune" ? TUNE_STEPS : progress?.mode === "deep" ? DEEP_STEPS : QUICK_STEPS;

  const maxHopMs = Math.max(20, ...(report?.hops.map((h) => h.avgMs ?? 0) ?? [0]), snapshot?.rttMs ?? 0);

  return (
    <div className="space-y-3.5">
      <div className="glass-card rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3.5">
            {report ? (
              <GaugeRing value={report.score} label="无线评分" size={76} invertColor />
            ) : (
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-emerald-500/25 bg-emerald-500/10">
                <Wifi className="h-5 w-5 text-emerald-400" />
              </div>
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-[15.5px] font-semibold tracking-tight text-zinc-100">Wi-Fi 诊断</h3>
                <span
                  className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${tunOnline ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" : "border-hairline bg-fill text-zinc-400"}`}
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-current" />
                  {tunOnline == null ? "TUN 未检测" : tunOnline ? "检测到 TUN" : "未检测到 TUN"}
                </span>
                {checkedTime && (
                  <span className="whitespace-nowrap text-[11px] text-zinc-500" title={checkedTime.full}>
                    {checkedTime.label} 检测
                  </span>
                )}
              </div>
              <div className="mt-1 break-words text-[12.5px] leading-relaxed text-zinc-400">
                {report ? report.attribution : "检查无线信号、网关和基准目标的响应，保留现有网络设置"}
              </div>
            </div>
          </div>

          {report && (
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {needsLocalTune && (
                <button
                  type="button"
                  onClick={(event) => askToChange(event.currentTarget, "auto_tune_all")}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl lg-cta px-3.5 py-2 text-[12px] font-semibold shadow-sm transition hover:brightness-105 disabled:opacity-50"
                  title="查看将调整的网络设置和断线风险"
                >
                  <Wand2 className={`h-3.5 w-3.5 ${isRunningFix ? "animate-pulse" : ""}`} />
                  {isRunningFix ? "调优中..." : "自动调优"}
                </button>
              )}

              <div className="flex items-center gap-0.5 rounded-xl border border-hairline bg-well p-0.5">
                <button
                  type="button"
                  title={checkedTime ? `上次检测 ${checkedTime.full}` : "检测无线信号和延迟"}
                  onClick={() => onRunDiag(false)}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-[12px] font-medium text-zinc-200 transition hover:bg-hover disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 text-emerald-400 ${isRunningDiag ? "animate-spin" : ""}`} />
                  快速体检
                </button>
                <button
                  type="button"
                  onClick={() => onRunDiag(true)}
                  title="依次测量上下行负载，可能暂时影响其他应用"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-[12px] font-medium text-zinc-200 transition hover:bg-hover disabled:opacity-50"
                >
                  <Zap className="h-3.5 w-3.5 text-amber-400" />
                  负载测速
                </button>
              </div>

              <button
                type="button"
                onClick={handleCopyPrompt}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-hairline bg-fill px-3 py-2 text-[12px] font-medium text-zinc-200 transition hover:bg-hover"
              >
                {copiedPrompt ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <AiMark className="text-sky-400" />}
                {copiedPrompt ? "已复制" : "AI 诊断包"}
              </button>
            </div>
          )}
        </div>

        {showProgressBar && (
          <div className="mt-3.5 rounded-xl border border-emerald-500/25 bg-well p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2 text-[12.5px] font-medium text-zinc-100">
                <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-400" />
                <span className="truncate">{progress?.stageLabel ?? "串行诊断中..."}</span>
              </div>
              <span className="shrink-0 font-mono-num text-[14px] font-semibold text-emerald-300">{progressPct}%</span>
            </div>

            <div className="relative mt-2 h-2 w-full overflow-hidden rounded-full bg-track">
              <div
                className="progress-shimmer relative h-full rounded-full bg-gradient-to-r from-emerald-500 via-teal-400 to-sky-400 transition-all duration-500 ease-out"
                style={{ width: `${progressPct}%` }}
              />
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {stepNames.map((name, i) => {
                const idx = i + 1;
                const current = progress?.stepIndex ?? 1;
                const done = idx < current || progressPct >= 100;
                const active = idx === current && progressPct < 100;
                return (
                  <span
                    key={name}
                    className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                      done
                        ? "border-emerald-500/30 bg-emerald-500/12 text-emerald-300"
                        : active
                          ? "border-sky-400/40 bg-sky-500/15 text-sky-200"
                          : "border-hairline bg-fill text-zinc-500"
                    }`}
                  >
                    {done ? <Check className="h-3 w-3" /> : <span className="font-mono-num">{idx}.</span>}
                    {name}
                  </span>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {lastFix && lastFix.steps.length > 0 && <WifiTuneDiffCard lastFix={lastFix} report={report} prevReport={prevReport} />}

      {report?.error && (
        <div className="flex items-center gap-2.5 rounded-2xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-[12.5px] text-amber-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
          <span>{report.error}</span>
        </div>
      )}

      {!report ? (
        <WifiEmptyState busy={busy} isRunningDiag={isRunningDiag} onRunDiag={onRunDiag} />
      ) : (
        <>
          <RadioCards report={report} />

          <div className="grid grid-cols-12 items-stretch gap-3.5">
            <div className="glass-card col-span-6 flex flex-col justify-between rounded-2xl p-4">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                  <Activity className="h-4 w-4 text-sky-400" />
                  分段延迟
                </div>
                <span className="text-[11.5px] text-zinc-500">均值 / 抖动</span>
              </div>

              <div className="space-y-2.5">
                {report.hops.length === 0 && <p className="py-3 text-[12px] text-zinc-400">暂无有效延迟样本</p>}
                {report.hops.map((hop) => (
                  <WifiHop key={hop.key} hop={hop} maxHopMs={maxHopMs} />
                ))}

                {snapshot?.rttMs != null && (
                  <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.06] px-3.5 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-medium text-emerald-200" title={rttMethod.detail}>
                        VPS 实时延迟（{rttMethod.label}）
                      </span>
                      <div className="flex shrink-0 items-center gap-3 whitespace-nowrap font-mono-num text-[12px]">
                        <strong className="text-emerald-300">{Math.round(snapshot.rttMs)}ms</strong>
                        <span className="text-zinc-400">±{snapshot.jitterMs}ms</span>
                      </div>
                    </div>
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-track">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-teal-300"
                        style={{ width: `${Math.max(8, Math.min(100, Math.round((snapshot.rttMs / maxHopMs) * 100)))}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="glass-card col-span-6 flex flex-col justify-between rounded-2xl p-4">
              <div>
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                    <Sparkles className="h-4 w-4 text-sky-400" />5 GHz 周边网络
                  </div>
                  {report.recommendedChannel && !report.congestion5ghz.some((b) => b.isCurrent && b.recommended) && (
                    <span className="shrink-0 whitespace-nowrap rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-0.5 font-mono-num text-[11px] text-emerald-300">
                      可比较 {report.recommendedChannel}
                    </span>
                  )}
                </div>

                <div className="space-y-2.5">
                  {report.congestion5ghz.length === 0 && <p className="py-3 text-[12px] text-zinc-400">未测得周边信道数据</p>}
                  {report.congestion5ghz.map((block) => {
                    const pct = Math.min(100, Math.round((block.neighborCount / maxNeighbors) * 100));
                    const barColor =
                      block.coChannelStrong > 0 || block.neighborCount >= 4
                        ? "bg-rose-500/85"
                        : block.neighborCount >= 2
                          ? "bg-amber-400/85"
                          : "bg-emerald-400/85";
                    return (
                      <div key={block.bandLabel} className="rounded-xl border border-hairline bg-well px-3.5 py-2.5">
                        <div className="flex items-center justify-between gap-2 text-[12px]">
                          <div className="flex min-w-0 items-center gap-1.5 font-medium text-zinc-200">
                            <span className="truncate">{block.bandLabel}</span>
                            {block.isCurrent && (
                              <span className="shrink-0 whitespace-nowrap rounded bg-sky-500/20 px-1.5 py-0.5 text-[11px] text-sky-300">当前</span>
                            )}
                            {block.recommended && (
                              <span className="shrink-0 whitespace-nowrap rounded bg-emerald-500/20 px-1.5 py-0.5 text-[11px] text-emerald-300">较少</span>
                            )}
                          </div>
                          <span className="shrink-0 whitespace-nowrap font-mono-num text-[11.5px] text-zinc-400">
                            {block.neighborCount} 邻居
                            {block.coChannelStrong > 0 ? ` · ${block.coChannelStrong} 强源` : ""}
                          </span>
                        </div>
                        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-track">
                          <div
                            className={`h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none ${barColor}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="mt-3 border-t border-hairline pt-3">
                <div className="flex items-center justify-between gap-3 rounded-xl border border-hairline bg-well px-3.5 py-2.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <Gauge className="h-4 w-4 shrink-0 text-amber-400" />
                    {report.bufferbloat ? (
                      <div className="flex flex-wrap items-center gap-2.5 font-mono-num text-[12px]">
                        <span className="font-semibold text-emerald-300">
                          ↓{report.bufferbloat.downlinkMbps ?? "--"} / ↑{report.bufferbloat.uplinkMbps ?? "--"} Mbps
                        </span>
                        <span className="font-semibold text-amber-300">{report.bufferbloat.rpm ?? "--"} RPM</span>
                      </div>
                    ) : (
                      <span className="truncate text-[12px] text-zinc-400">吞吐与负载响应暂无数据</span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => onRunDiag(true)}
                    title="依次测量上下行负载，可能暂时影响其他应用"
                    disabled={busy}
                    className="shrink-0 whitespace-nowrap rounded-lg border border-amber-500/30 bg-amber-500/12 px-2.5 py-1 text-[11.5px] font-medium text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-50"
                  >
                    {report.bufferbloat ? "重测 RPM" : "测 RPM"}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="glass-card rounded-2xl p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                <Wrench className="h-4 w-4 text-emerald-400" />
                诊断结论
              </div>
              <button
                type="button"
                onClick={() => onRunSafeFix("flush_dns_cache")}
                disabled={busy}
                className="shrink-0 whitespace-nowrap rounded-lg border border-hairline bg-fill px-2.5 py-1 text-[11.5px] text-zinc-300 transition hover:bg-hover disabled:opacity-50"
              >
                清理本机 DNS 缓存
              </button>
            </div>

            <div className={report.findings.length > 1 ? "grid grid-cols-2 gap-2.5" : "space-y-2.5"}>
              {report.findings.length === 0 && <div className="text-[12px] text-zinc-400">暂无可核验的诊断结论</div>}
              {report.findings.map((item) => (
                <div key={`${item.code}-${item.title}`} className="rounded-xl border border-hairline bg-well px-3.5 py-3" title={item.evidence}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`shrink-0 whitespace-nowrap rounded-md border px-2 py-0.5 font-mono-num text-[11px] font-semibold ${severityStyle(
                          item.severity,
                        )}`}
                      >
                        {item.severity}
                      </span>
                      <span className="truncate text-[13px] font-semibold text-zinc-100">{item.title}</span>
                    </div>
                    {item.code === "BAND_24GHZ_FALLBACK" && (
                      <button
                        type="button"
                        onClick={(event) => askToChange(event.currentTarget, "reconnect_5ghz")}
                        disabled={busy}
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg lg-cta px-2.5 py-1 text-[11.5px] font-semibold transition disabled:opacity-50"
                      >
                        <RefreshCw className="h-3 w-3" />
                        重连 Wi-Fi
                      </button>
                    )}
                    {item.code === "SERVICE_ORDER" && (
                      <button
                        type="button"
                        onClick={(event) => askToChange(event.currentTarget, "prioritize_wifi")}
                        disabled={busy}
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg lg-cta px-2.5 py-1 text-[11.5px] font-semibold transition disabled:opacity-50"
                      >
                        <ArrowUpCircle className="h-3 w-3" />
                        置顶 Wi-Fi
                      </button>
                    )}
                  </div>
                  <div className="mt-1.5 text-[12px] leading-relaxed text-zinc-400">{item.evidence}</div>
                  {item.severity !== "OK" && item.action && <div className="mt-1 text-[12px] leading-relaxed text-zinc-300">{item.action}</div>}
                </div>
              ))}
            </div>
          </div>
        </>
      )}
      <ConfirmModal
        open={Boolean(change)}
        title={change?.title ?? ""}
        message={change?.message ?? ""}
        confirmLabel={change?.label}
        danger
        onClose={() => setPending(null)}
        onConfirm={() => {
          if (pending && !busy) onRunSafeFix(pending);
          setPending(null);
        }}
      />
    </div>
  );
};
