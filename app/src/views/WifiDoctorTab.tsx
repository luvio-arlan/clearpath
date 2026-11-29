import React, { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ArrowUpCircle,
  Bot,
  Check,
  CheckCircle2,
  ExternalLink,
  Gauge,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wand2,
  Wifi,
  Wrench,
  XCircle,
  Zap,
} from "lucide-react";
import type {
  LocalWifiReport,
  TelemetrySnapshot,
  WifiDiagProgress,
  WifiFixAction,
  WifiQuickFixResult,
} from "../types/telemetry";
import { GaugeRing } from "../components/GaugeRing";
import { WifiRouterGuideCard } from "../components/WifiRouterGuideCard";
import { buildWifiOptimizePrompt } from "../lib/diagnostic";
import { copyText } from "../lib/clipboard";
import { isTauriRuntime } from "../lib/tauri";

interface WifiDoctorTabProps {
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

const QUICK_STEPS = ["射频与信道", "网关与 TUN", "网关 Ping", "国内外基准"];
const DEEP_STEPS = ["射频与信道", "网关与 TUN", "网关 Ping", "国内外基准", "吞吐 RPM"];
const TUNE_STEPS = ["Wi-Fi 置顶", "5GHz 检查", "DNS 缓清", "TUN 验真"];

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

function attributionStyle(source: string): string {
  switch (source) {
    case "local_wifi":
      return "border-rose-500/30 bg-rose-500/[0.08] text-rose-200";
    case "local_bufferbloat":
    case "wan_or_proxy":
      return "border-amber-500/30 bg-amber-500/[0.08] text-amber-200";
    default:
      return "border-emerald-500/30 bg-emerald-500/[0.08] text-emerald-200";
  }
}

export const WifiDoctorTab: React.FC<WifiDoctorTabProps> = ({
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
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const busy = isRunningDiag || isRunningFix;

  const handleCopyPrompt = async () => {
    const prompt = buildWifiOptimizePrompt(report, snapshot);
    if (!(await copyText(prompt))) {
      onToast("复制失败，请先点击窗口后重试");
      return;
    }
    setCopiedPrompt(true);
    onToast("已复制脱敏 Wi-Fi AI 调优包（内置路由器品牌与 AI 风控红线）");
    setTimeout(() => setCopiedPrompt(false), 2000);
  };

  const handleOpenRouter = async () => {
    const url = report?.routerAdminUrl ?? (report?.gatewayIp ? `http://${report.gatewayIp}` : null);
    if (!url) {
      onToast("请先执行一次体检以识别路由器网关地址");
      return;
    }
    try {
      if (isTauriRuntime()) await openUrl(url);
      else window.open(url, "_blank", "noopener,noreferrer");
      onToast(`已打开路由器后台：${url}`);
    } catch {
      onToast(`请在浏览器手动打开 ${url}`);
    }
  };

  const maxNeighbors = Math.max(1, ...(report?.congestion5ghz.map((b) => b.neighborCount) ?? [1]));
  const tunOnline = report?.tunActive ?? Boolean(snapshot?.localShield.tunEnabled);
  const gwHop = report?.hops.find((h) => h.key === "gateway");
  const prevGwHop = prevReport?.hops.find((h) => h.key === "gateway");

  const showProgressBar = busy || Boolean(progress?.running);
  const progressPct = Math.max(6, Math.min(100, progress?.percent ?? 12));
  const stepNames =
    progress?.mode === "tune"
      ? TUNE_STEPS
      : progress?.mode === "deep"
        ? DEEP_STEPS
        : QUICK_STEPS;

  const maxHopMs = Math.max(
    20,
    ...(report?.hops.map((h) => h.avgMs ?? 0) ?? [0]),
    snapshot?.rttMs ?? 0
  );

  return (
    <div className="space-y-3.5">
      {/* Top Hero Cockpit Card */}
      <div className="glass-card rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <GaugeRing value={report ? report.score : 0} label="Wi-Fi 健康分" size={82} invertColor />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-[15.5px] font-semibold tracking-tight text-zinc-100">
                  本机 Wi-Fi 深度医生
                </h3>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-0.5 text-[10.5px] font-medium text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  {tunOnline ? "TUN 锁定 · AI 风控 0 影响" : "零改动安全护盾"}
                </span>
                {report?.routerBrand && (
                  <span className="rounded-full border border-white/10 bg-white/6 px-2.5 py-0.5 font-mono-num text-[10.5px] text-zinc-300">
                    {report.routerBrand}
                  </span>
                )}
              </div>
              <p className="mt-1 text-[12px] text-zinc-400">
                严格串行排查射频与第一跳，一键自动调优本机并给出路由器精确 5GHz 方案，全程不影响海外 AI 使用
              </p>
            </div>
          </div>

          {/* Primary & Secondary Action Controls */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => onRunSafeFix("auto_tune_all")}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 px-3.5 py-2 text-[12px] font-semibold text-zinc-950 shadow-sm transition hover:brightness-105 disabled:opacity-50"
              title="自动依次执行：Wi-Fi 服务优先级置顶 + 2.4GHz 拉回 5GHz + 清理过期 DNS 缓存 + TUN 验真 + 自动复测对比"
            >
              <Wand2 className={`h-3.5 w-3.5 ${isRunningFix ? "animate-pulse" : ""}`} />
              {isRunningFix ? "自动调优中..." : "一键自动调优本机"}
            </button>

            <div className="flex items-center gap-0.5 rounded-xl border border-white/10 bg-black/30 p-0.5">
              <button
                onClick={() => onRunDiag(false)}
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11.5px] font-medium text-zinc-200 transition hover:bg-white/10 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 text-emerald-400 ${isRunningDiag ? "animate-spin" : ""}`} />
                快速体检
              </button>
              <button
                onClick={() => onRunDiag(true)}
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11.5px] font-medium text-zinc-200 transition hover:bg-white/10 disabled:opacity-50"
                title="追加 Apple networkQuality 吞吐与 Bufferbloat RPM 测试"
              >
                <Zap className="h-3.5 w-3.5 text-amber-400" />
                深度 + RPM
              </button>
            </div>

            <button
              onClick={handleCopyPrompt}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/6 px-3 py-2 text-[11.5px] font-medium text-zinc-200 transition hover:bg-white/12"
            >
              {copiedPrompt ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Bot className="h-3.5 w-3.5 text-sky-400" />
              )}
              {copiedPrompt ? "已复制" : "AI 调优包"}
            </button>
          </div>
        </div>

        {/* Real-Time Streaming Serial Progress Bar */}
        {showProgressBar && (
          <div className="mt-3.5 rounded-xl border border-emerald-500/25 bg-black/30 p-3.5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[12.5px] font-semibold text-zinc-100">
                  <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-400" />
                  <span className="truncate">{progress?.stageLabel ?? "正在执行严格串行诊断..."}</span>
                </div>
                <div className="mt-0.5 truncate text-[11px] text-zinc-400">
                  {progress?.detail ?? "保持单通道串行采集，零并发互扰"}
                </div>
              </div>
              <div className="shrink-0 font-mono-num text-[15px] font-semibold text-emerald-300">
                {progressPct}%
              </div>
            </div>

            <div className="relative mt-2.5 h-2 w-full overflow-hidden rounded-full bg-white/8">
              <div
                className="progress-shimmer relative h-full rounded-full bg-gradient-to-r from-emerald-500 via-teal-400 to-sky-400 transition-all duration-500 ease-out"
                style={{ width: `${progressPct}%` }}
              />
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              {stepNames.map((name, i) => {
                const idx = i + 1;
                const current = progress?.stepIndex ?? 1;
                const done = idx < current || progressPct >= 100;
                const active = idx === current && progressPct < 100;
                return (
                  <span
                    key={name}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition ${
                      done
                        ? "border-emerald-500/30 bg-emerald-500/12 text-emerald-300"
                        : active
                          ? "border-sky-400/40 bg-sky-500/15 text-sky-200"
                          : "border-white/8 bg-white/[0.03] text-zinc-500"
                    }`}
                  >
                    {done ? <Check className="h-2.5 w-2.5" /> : <span className="font-mono-num">{idx}.</span>}
                    {name}
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {/* Attribution Verdict Banner */}
        {report && !showProgressBar && (
          <div
            className={`mt-3.5 flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-[12px] ${attributionStyle(
              report.attributionSource
            )}`}
          >
            {report.attributionSource === "optimal" ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            ) : (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            )}
            <div className="leading-relaxed">
              <span className="font-semibold">全链路归因：</span>
              {report.attribution}
            </div>
          </div>
        )}
      </div>

      {/* Auto-Tune Execution Details & Before/After Diff Card */}
      {lastFix && lastFix.steps.length > 0 && (
        <div className="glass-card rounded-2xl border-emerald-500/25 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              自动调优执行报告（{lastFix.tunIntact ? "TUN 完好 · 零风控" : "本机优化完成"}）
            </div>
            {prevReport && report && (
              <div className="flex flex-wrap items-center gap-2 font-mono-num text-[11px]">
                <span className="rounded-lg border border-white/8 bg-black/25 px-2 py-0.5 text-zinc-300">
                  评分 {prevReport.score} <ArrowRight className="inline h-3 w-3 text-emerald-400" />{" "}
                  <strong className="text-emerald-300">{report.score}</strong>
                </span>
                <span className="rounded-lg border border-white/8 bg-black/25 px-2 py-0.5 text-zinc-300">
                  频段 {prevReport.radio.band} <ArrowRight className="inline h-3 w-3 text-emerald-400" />{" "}
                  <strong className="text-emerald-300">{report.radio.band}</strong>
                </span>
                {prevGwHop?.avgMs != null && gwHop?.avgMs != null && (
                  <span className="rounded-lg border border-white/8 bg-black/25 px-2 py-0.5 text-zinc-300">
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
                className="flex items-start gap-2 rounded-xl border border-white/6 bg-black/25 px-3 py-2 text-[11.5px]"
              >
                {s.status === "applied" ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                ) : s.status === "failed" ? (
                  <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                ) : (
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400" />
                )}
                <div className="min-w-0">
                  <div className="font-medium text-zinc-200">{s.title}</div>
                  <div className="text-[11px] text-zinc-400">{s.detail}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {report?.error && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-amber-500/25 bg-amber-500/10 p-4 text-[12px] text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div>{report.error}</div>
        </div>
      )}

      {!report ? (
        <div className="glass-card rounded-2xl p-7">
          <div className="text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-emerald-500/25 bg-emerald-500/12">
              <Wifi className="h-6 w-6 text-emerald-400" />
            </div>
            <h4 className="mt-3 text-[14.5px] font-semibold text-zinc-100">
              从本机 Wi-Fi 到海外 VPS，三步完成零风控全链路提速
            </h4>
            <p className="mt-1 text-[12px] text-zinc-400">
              全程不关代理 TUN、不改节点与系统 DNS，100% 保护 Claude / ChatGPT / Gemini 风控环境
            </p>
          </div>

          <div className="mt-5 grid grid-cols-3 gap-3">
            {[
              { step: "01", title: "6 秒严格串行体检", desc: "扫描射频 SNR、周边 5GHz 拥堵与贴脸干扰，对比网关与 VPS 延迟" },
              { step: "02", title: "一键自动调优本机", desc: "自动置顶 Wi-Fi 优先级、2.4GHz 拉回 5GHz、清理过期 DNS 缓存并验真 TUN" },
              { step: "03", title: "路由器品牌精确指导", desc: "自动识别路由器品牌并直达后台，给出 5GHz 信道/160MHz/OFDMA 精确值" },
            ].map((item) => (
              <div key={item.step} className="rounded-xl border border-white/7 bg-black/25 p-3.5">
                <div className="font-mono-num text-[11px] font-semibold text-emerald-400">
                  STEP {item.step}
                </div>
                <div className="mt-1 text-[13px] font-semibold text-zinc-100">{item.title}</div>
                <div className="mt-1 text-[11.5px] leading-relaxed text-zinc-400">{item.desc}</div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <>
          {/* Row 1: 4 Flagship KPI Cards */}
          <div className="grid grid-cols-4 gap-3">
            <div className="glass-card glass-card-hover rounded-2xl p-3.5">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span>频段与信道</span>
                <span className="rounded bg-white/6 px-1.5 py-0.5 font-mono-num text-[10px] text-zinc-300">
                  {report.radio.channelWidthMhz ? `${report.radio.channelWidthMhz}MHz` : "--"}
                </span>
              </div>
              <div className="mt-1.5 flex items-baseline gap-1.5 font-mono-num">
                <span
                  className={`text-[21px] font-semibold leading-none ${
                    report.radio.band === "2.4GHz" ? "text-rose-300" : "text-emerald-300"
                  }`}
                >
                  {report.radio.band}
                </span>
                <span className="text-[13px] font-medium text-zinc-300">
                  CH {report.radio.channel ?? "--"}
                </span>
              </div>
              <div className="mt-1.5 text-[10.5px] text-zinc-500">
                {report.radio.isDfs ? "DFS 雷达避让 · 干净频段" : report.radio.band === "2.4GHz" ? "⚠ 建议立即拉回 5GHz" : "非 DFS 稳定频段"}
              </div>
            </div>

            <div className="glass-card glass-card-hover rounded-2xl p-3.5">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span>信号信噪比 SNR</span>
                <Radio className="h-3.5 w-3.5 text-emerald-400" />
              </div>
              <div className="mt-1.5 flex items-baseline gap-1 font-mono-num">
                <span className="text-[21px] font-semibold leading-none text-zinc-100">
                  {report.radio.snrDb ?? "--"}
                </span>
                <span className="text-[11.5px] text-zinc-400">dB</span>
              </div>
              <div className="mt-1.5 flex items-center justify-between font-mono-num text-[10.5px] text-zinc-500">
                <span>
                  {report.radio.rssiDbm ?? "--"} / {report.radio.noiseDbm ?? "--"} dBm
                </span>
                <span className={(report.radio.snrDb ?? 0) >= 35 ? "text-emerald-400" : "text-amber-400"}>
                  {(report.radio.snrDb ?? 0) >= 35 ? "极强" : (report.radio.snrDb ?? 0) >= 22 ? "良好" : "偏弱"}
                </span>
              </div>
            </div>

            <div className="glass-card glass-card-hover rounded-2xl p-3.5">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span>物理协商速率</span>
                <span className="font-mono-num text-[10px] text-zinc-500">
                  {report.radio.mcsIndex != null ? `MCS ${report.radio.mcsIndex}` : "PHY"}
                </span>
              </div>
              <div className="mt-1.5 flex items-baseline gap-1 font-mono-num">
                <span className="text-[21px] font-semibold leading-none text-sky-300">
                  {report.radio.txRateMbps != null ? Math.round(report.radio.txRateMbps) : "--"}
                </span>
                <span className="text-[11.5px] text-zinc-400">Mbps</span>
              </div>
              <div className="mt-1.5 truncate font-mono-num text-[10.5px] text-zinc-500">
                {report.radio.phyMode ?? "未知协议"} · {report.radio.interface}
              </div>
            </div>

            <div className="glass-card glass-card-hover rounded-2xl p-3.5">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span>第一跳网关延迟</span>
                <span
                  className={`font-mono-num text-[10px] ${
                    report.wifiServiceRank === 1 ? "text-emerald-400" : "text-amber-400"
                  }`}
                >
                  顺位 #{report.wifiServiceRank ?? "--"}
                </span>
              </div>
              <div className="mt-1.5 flex items-baseline gap-1 font-mono-num">
                <span className="text-[21px] font-semibold leading-none text-zinc-100">
                  {gwHop?.avgMs != null ? gwHop.avgMs : "--"}
                </span>
                <span className="text-[11.5px] text-zinc-400">ms</span>
              </div>
              <div className="mt-1.5 font-mono-num text-[10.5px] text-zinc-500">
                抖动 ±{gwHop?.jitterMs ?? "--"}ms · 丢包 {gwHop?.lossPct ?? 0}%
              </div>
            </div>
          </div>

          {/* Row 2: 7:5 Golden Split */}
          <div className="grid grid-cols-12 gap-3.5">
            {/* Left Column (7 cols): Latency Ladder + Actionable Findings */}
            <div className="col-span-7 space-y-3.5">
              <div className="glass-card rounded-2xl p-4">
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                    <Activity className="h-4 w-4 text-sky-400" />
                    全链路串行延迟阶梯（本机 → 跨洋 VPS）
                  </div>
                  <span className="text-[11px] text-zinc-500">逐跳串行 · 一眼定位卡顿跳</span>
                </div>

                <div className="space-y-2.5">
                  {report.hops.map((hop) => {
                    const pct = Math.max(4, Math.min(100, Math.round(((hop.avgMs ?? 0) / maxHopMs) * 100)));
                    const barColor =
                      hop.key === "gateway"
                        ? (hop.jitterMs ?? 0) > 8
                          ? "bg-rose-400"
                          : "bg-emerald-400"
                        : hop.key === "cn_dns"
                          ? "bg-sky-400"
                          : "bg-indigo-400";
                    return (
                      <div key={hop.key} className="rounded-xl border border-white/6 bg-black/25 px-3.5 py-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-[12px] font-medium text-zinc-100">
                            <span>{hop.label}</span>
                            <span className="font-mono-num text-[10.5px] text-zinc-500">{hop.target}</span>
                          </div>
                          <div className="flex items-center gap-3 font-mono-num text-[11.5px]">
                            <span className="text-zinc-200 font-semibold">
                              {hop.avgMs != null ? `${hop.avgMs}ms` : "--"}
                            </span>
                            <span className="text-zinc-400">
                              峰 {hop.maxMs != null ? `${hop.maxMs}ms` : "--"}
                            </span>
                            <span className={(hop.jitterMs ?? 0) > 8 && hop.key === "gateway" ? "text-rose-300" : "text-emerald-300"}>
                              ±{hop.jitterMs ?? "--"}ms
                            </span>
                          </div>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/8">
                          <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}

                  {snapshot?.rttMs != null && (
                    <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.06] px-3.5 py-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-[12px] font-medium text-emerald-200">
                          当前海外 VPS（物理网卡直测）
                        </div>
                        <div className="flex items-center gap-3 font-mono-num text-[11.5px]">
                          <strong className="text-emerald-300">{Math.round(snapshot.rttMs)}ms</strong>
                          <span className="text-zinc-400">±{snapshot.jitterMs}ms</span>
                        </div>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/8">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-teal-300"
                          style={{ width: `${Math.max(8, Math.min(100, Math.round((snapshot.rttMs / maxHopMs) * 100)))}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Actionable P0 / P1 / P2 Findings */}
              <div className="glass-card rounded-2xl p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                    <Wrench className="h-4 w-4 text-amber-400" />
                    P0 / P1 / P2 降速元凶与一键修复
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => onRunSafeFix("prioritize_wifi")}
                      disabled={busy}
                      className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[10.5px] text-zinc-300 transition hover:bg-white/10 disabled:opacity-50"
                    >
                      置顶 Wi-Fi
                    </button>
                    <button
                      onClick={() => onRunSafeFix("reconnect_5ghz")}
                      disabled={busy}
                      className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[10.5px] text-zinc-300 transition hover:bg-white/10 disabled:opacity-50"
                    >
                      拉回 5GHz
                    </button>
                    <button
                      onClick={() => onRunSafeFix("flush_dns_cache")}
                      disabled={busy}
                      className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[10.5px] text-zinc-300 transition hover:bg-white/10 disabled:opacity-50"
                    >
                      清 DNS 缓存
                    </button>
                  </div>
                </div>

                <div className="space-y-2.5">
                  {report.findings.map((item) => (
                    <div
                      key={`${item.code}-${item.title}`}
                      className="rounded-xl border border-white/7 bg-black/25 p-3.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`rounded-md border px-2 py-0.5 font-mono-num text-[10.5px] font-semibold ${severityStyle(
                              item.severity
                            )}`}
                          >
                            {item.severity}
                          </span>
                          <span className="text-[12.5px] font-semibold text-zinc-100">{item.title}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          {item.code === "BAND_24GHZ_FALLBACK" && (
                            <button
                              onClick={() => onRunSafeFix("reconnect_5ghz")}
                              disabled={busy}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
                            >
                              <RefreshCw className="h-3 w-3" />
                              立即拉回 5GHz
                            </button>
                          )}
                          {item.code === "SERVICE_ORDER" && (
                            <button
                              onClick={() => onRunSafeFix("prioritize_wifi")}
                              disabled={busy}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
                            >
                              <ArrowUpCircle className="h-3 w-3" />
                              一键置顶
                            </button>
                          )}
                          {(item.code === "CO_CHANNEL_CONGESTION" || item.code === "WIDTH_80_CAP") && (
                            <button
                              onClick={handleOpenRouter}
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/25"
                            >
                              <ExternalLink className="h-3 w-3" />
                              去路由器调优
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="mt-1.5 font-mono-num text-[11px] text-zinc-400">
                        铁证：{item.evidence}
                      </div>
                      <div className="mt-1 text-[11.5px] leading-relaxed text-zinc-300">
                        方案：{item.action}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Right Column (5 cols): 5GHz Congestion + Bufferbloat + Router Assistant */}
            <div className="col-span-5 space-y-3.5">
              {/* 5GHz Channel Heatmap */}
              <div className="glass-card rounded-2xl p-4">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                    <Sparkles className="h-4 w-4 text-sky-400" />
                    周边 5GHz 信道热力
                  </div>
                  {report.recommendedChannel && (
                    <span className="rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 font-mono-num text-[10.5px] text-emerald-300">
                      推荐 {report.recommendedChannel}
                    </span>
                  )}
                </div>

                <div className="space-y-2.5">
                  {report.congestion5ghz.map((block) => {
                    const pct = Math.min(100, Math.round((block.neighborCount / maxNeighbors) * 100));
                    const barColor =
                      block.coChannelStrong > 0 || block.neighborCount >= 4
                        ? "bg-rose-500/85"
                        : block.neighborCount >= 2
                          ? "bg-amber-400/85"
                          : "bg-emerald-400/85";
                    return (
                      <div key={block.bandLabel} className="rounded-xl border border-white/6 bg-black/25 px-3 py-2.5">
                        <div className="flex items-center justify-between gap-2 text-[11.5px]">
                          <div className="flex items-center gap-1.5 font-medium text-zinc-200">
                            <span>{block.bandLabel}</span>
                            {block.isCurrent && (
                              <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] text-sky-300">
                                当前
                              </span>
                            )}
                            {block.recommended && (
                              <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] text-emerald-300">
                                优选
                              </span>
                            )}
                          </div>
                          <span className="font-mono-num text-[11px] text-zinc-400">
                            {block.neighborCount} 邻居
                            {block.coChannelStrong > 0 ? ` · ${block.coChannelStrong} 强源` : ""}
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/8">
                          <div
                            className={`h-full rounded-full transition-all duration-500 ${barColor}`}
                            style={{ width: `${Math.max(block.neighborCount > 0 ? 12 : 4, pct)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Bufferbloat / RPM */}
              <div className="glass-card rounded-2xl p-4">
                <div className="mb-2.5 flex items-center justify-between">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                    <Gauge className="h-4 w-4 text-amber-400" />
                    吞吐与 Bufferbloat (RPM)
                  </div>
                  {report.bufferbloat?.responsivenessGrade && (
                    <span className="rounded-full border border-white/10 bg-white/6 px-2.5 py-0.5 font-mono-num text-[10.5px] text-zinc-200">
                      {report.bufferbloat.responsivenessGrade}
                    </span>
                  )}
                </div>

                {report.bufferbloat ? (
                  <div className="space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <div className="rounded-xl border border-white/6 bg-black/25 p-2.5">
                        <div className="text-[10.5px] text-zinc-500">下行 / 上行吞吐</div>
                        <div className="mt-1 font-mono-num text-[13px] font-semibold text-emerald-300">
                          ↓{report.bufferbloat.downlinkMbps ?? "--"} · ↑{report.bufferbloat.uplinkMbps ?? "--"}{" "}
                          <span className="text-[10px] text-zinc-400">Mbps</span>
                        </div>
                      </div>
                      <div className="rounded-xl border border-white/6 bg-black/25 p-2.5">
                        <div className="text-[10.5px] text-zinc-500">空载 → 满载 · RPM</div>
                        <div className="mt-1 font-mono-num text-[13px] font-semibold text-amber-300">
                          {report.bufferbloat.rpm != null ? `${report.bufferbloat.rpm} RPM` : "--"}
                        </div>
                      </div>
                    </div>
                    <div className="truncate font-mono-num text-[10.5px] text-zinc-500">
                      空载 {report.bufferbloat.idleLatencyMs ?? "--"}ms → 满载{" "}
                      {report.bufferbloat.loadedLatencyMs ?? "--"}ms ·{" "}
                      {report.bufferbloat.interfaceName?.startsWith("utun")
                        ? "经 TUN 隧道端到端"
                        : report.bufferbloat.interfaceName ?? "本地网卡"}
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-dashed border-white/10 bg-black/20 px-3.5 py-3">
                    <div className="text-[11.5px] text-zinc-400">
                      快速体检已跳过带宽压测（零干扰）
                    </div>
                    <button
                      onClick={() => onRunDiag(true)}
                      disabled={busy}
                      className="shrink-0 rounded-lg border border-amber-500/30 bg-amber-500/12 px-2.5 py-1 text-[11px] font-medium text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-50"
                    >
                      测 RPM
                    </button>
                  </div>
                )}
              </div>

              {/* Brand-Aware Router Guide Card */}
              <WifiRouterGuideCard
                report={report}
                onCopyAiPrompt={handleCopyPrompt}
                onToast={onToast}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
};
