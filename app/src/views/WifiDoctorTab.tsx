import React, { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ArrowUpCircle,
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
  PlatformInfo,
  TelemetrySnapshot,
  WifiDiagProgress,
  WifiFixAction,
  WifiQuickFixResult,
} from "../types/telemetry";
import { GaugeRing } from "../components/GaugeRing";
import { AiMark } from "../components/AiBrandIcon";
import { WifiRouterGuideCard } from "../components/WifiRouterGuideCard";
import { buildWifiOptimizePrompt } from "../lib/diagnostic";
import { copyText } from "../lib/clipboard";
import { isTauriRuntime } from "../lib/tauri";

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

const QUICK_STEPS = ["射频扫描", "网关与 TUN", "网关探测", "基准对照"];
const DEEP_STEPS = ["射频扫描", "网关与 TUN", "网关探测", "基准对照", "吞吐 RPM"];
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
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const busy = isRunningDiag || isRunningFix;

  const handleCopyPrompt = async () => {
    const prompt = buildWifiOptimizePrompt(report, snapshot, platformInfo.os);
    if (!(await copyText(prompt))) {
      onToast("复制失败，请先点击窗口后重试");
      return;
    }
    setCopiedPrompt(true);
    onToast("已复制脱敏 Wi-Fi 调优包（内置 AI 风控红线）");
    setTimeout(() => setCopiedPrompt(false), 2000);
  };

  const handleOpenRouter = async () => {
    const url = report?.routerAdminUrl ?? (report?.gatewayIp ? `http://${report.gatewayIp}` : null);
    if (!url) {
      onToast("请先体检以识别路由器地址");
      return;
    }
    try {
      if (isTauriRuntime()) await openUrl(url);
      else window.open(url, "_blank", "noopener,noreferrer");
      onToast(`已打开路由器后台：${url}`);
    } catch {
      onToast(`请手动访问 ${url}`);
    }
  };

  const maxNeighbors = Math.max(1, ...(report?.congestion5ghz.map((b) => b.neighborCount) ?? [1]));
  const tunOnline = report?.tunActive ?? Boolean(snapshot?.localShield.tunEnabled);
  const gwHop = report?.hops.find((h) => h.key === "gateway");
  const prevGwHop = prevReport?.hops.find((h) => h.key === "gateway");

  const showProgressBar = busy || Boolean(progress?.running);
  const progressPct = Math.max(8, Math.min(100, progress?.percent ?? 12));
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
      {/* Row 1: Compact Hero + Live Progress */}
      <div className="glass-card rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3.5">
            {report ? (
              <GaugeRing value={report.score} label="Wi-Fi 分" size={76} invertColor />
            ) : (
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-emerald-500/25 bg-emerald-500/10">
                <Wifi className="h-5 w-5 text-emerald-400" />
              </div>
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-[15.5px] font-semibold tracking-tight text-zinc-100">
                  Wi-Fi 深度医生
                </h3>
                <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  {tunOnline ? "TUN 零风控护盾" : "零改动护盾"}
                </span>
              </div>
              <div className="mt-1 truncate text-[12.5px] text-zinc-400">
                {report ? report.attribution : "射频体检 · 本机一键调优 · 全程不触碰代理与 AI 风控"}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {report && (
              <button
                onClick={() => onRunSafeFix("auto_tune_all")}
                disabled={busy}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 px-3.5 py-2 text-[12px] font-semibold text-zinc-950 shadow-sm transition hover:brightness-105 disabled:opacity-50"
                title="自动置顶 Wi-Fi 优先级、2.4GHz 拉回 5GHz、清理陈旧 DNS 缓存并验真 TUN"
              >
                <Wand2 className={`h-3.5 w-3.5 ${isRunningFix ? "animate-pulse" : ""}`} />
                {isRunningFix ? "调优中..." : "一键自动调优"}
              </button>
            )}

            <div className="flex items-center gap-0.5 rounded-xl border border-white/10 bg-black/30 p-0.5">
              <button
                onClick={() => onRunDiag(false)}
                disabled={busy}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-[12px] font-medium text-zinc-200 transition hover:bg-white/10 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 text-emerald-400 ${isRunningDiag ? "animate-spin" : ""}`} />
                快速体检
              </button>
              <button
                onClick={() => onRunDiag(true)}
                disabled={busy}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-[12px] font-medium text-zinc-200 transition hover:bg-white/10 disabled:opacity-50"
              >
                <Zap className="h-3.5 w-3.5 text-amber-400" />
                深度 RPM
              </button>
            </div>

            <button
              onClick={handleCopyPrompt}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/10 bg-white/6 px-3 py-2 text-[12px] font-medium text-zinc-200 transition hover:bg-white/12"
            >
              {copiedPrompt ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <AiMark className="text-sky-400" />
              )}
              {copiedPrompt ? "已复制" : "调优诊断包"}
            </button>
          </div>
        </div>

        {/* Live Serial Progress Bar */}
        {showProgressBar && (
          <div className="mt-3.5 rounded-xl border border-emerald-500/25 bg-black/25 p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2 text-[12.5px] font-medium text-zinc-100">
                <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-400" />
                <span className="truncate">{progress?.stageLabel ?? "串行诊断中..."}</span>
              </div>
              <span className="shrink-0 font-mono-num text-[14px] font-semibold text-emerald-300">
                {progressPct}%
              </span>
            </div>

            <div className="relative mt-2 h-2 w-full overflow-hidden rounded-full bg-white/8">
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
                          : "border-white/8 bg-white/[0.03] text-zinc-500"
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

      {/* Auto-Tune Before/After Diff Card */}
      {lastFix && lastFix.steps.length > 0 && (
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
      )}

      {report?.error && (
        <div className="flex items-center gap-2.5 rounded-2xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-[12.5px] text-amber-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
          <span>{report.error}</span>
        </div>
      )}

      {!report ? (
        <div className="space-y-3.5">
          {/* Editorial Empty-State Hero */}
          <div className="glass-card rounded-2xl px-8 py-9 text-center">
            <div className="mx-auto inline-flex items-center gap-2 rounded-full border border-white/10 bg-black/25 px-3 py-1 text-[11px] font-medium text-zinc-400">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              <span>串行射频体检 · 约 6 秒出结果</span>
            </div>

            <h4 className="mt-4 text-[20px] font-semibold tracking-tight text-zinc-100">
              查清本地 Wi-Fi 掉速与抖动的真正根源
            </h4>
            <p className="mx-auto mt-2 max-w-[520px] text-[12.5px] leading-relaxed text-zinc-400">
              依次检测频段降频、5GHz 邻频拥堵、网关与公网跳点延迟及 Bufferbloat 缓冲膨胀；所有本机调优均遵守零风控红线，不改代理规则与出口 IP。
            </p>

            <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
              <button
                onClick={() => onRunDiag(false)}
                disabled={busy}
                className="inline-flex items-center gap-2 whitespace-nowrap rounded-xl bg-emerald-500 px-5 py-2.5 text-[12.5px] font-semibold text-zinc-950 shadow-sm transition hover:bg-emerald-400 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isRunningDiag ? "animate-spin" : ""}`} />
                {isRunningDiag ? "体检中..." : "开始快速体检"}
              </button>
              <button
                onClick={() => onRunSafeFix("auto_tune_all")}
                disabled={busy}
                className="inline-flex items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-white/6 px-4 py-2.5 text-[12.5px] font-medium text-zinc-200 transition hover:bg-white/12 disabled:opacity-50"
                title="自动置顶 Wi-Fi 优先级、2.4GHz 拉回 5GHz、清理陈旧 DNS 缓存并验真 TUN"
              >
                <Wand2 className={`h-3.5 w-3.5 text-emerald-400 ${isRunningFix ? "animate-pulse" : ""}`} />
                {isRunningFix ? "调优中..." : "一键自动调优"}
              </button>
              <button
                onClick={() => onRunDiag(true)}
                disabled={busy}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/8 bg-black/25 px-4 py-2.5 text-[12.5px] font-medium text-zinc-300 transition hover:bg-white/10 disabled:opacity-50"
              >
                <Zap className="h-3.5 w-3.5 text-amber-400" />
                深度 RPM 测速
              </button>
            </div>
          </div>

          {/* 3-Column Capability Showcase */}
          <div className="grid grid-cols-3 gap-3.5">
            {[
              {
                step: "01",
                icon: Radio,
                tone: "text-emerald-400",
                title: "射频与拥堵透视",
                desc: "扫描当前频段、信道频宽、SNR 信噪比与 5GHz 邻频干扰密度，精准定位降频元凶。",
              },
              {
                step: "02",
                icon: Wand2,
                tone: "text-sky-400",
                title: "安全本机调优",
                desc: "一键置顶 Wi-Fi 网卡优先级、2.4GHz 拉回 5GHz、刷新陈旧 DNS 缓存并验真 TUN 状态。",
              },
              {
                step: "03",
                icon: ShieldCheck,
                tone: "text-amber-400",
                title: "路由与 AI 协防",
                desc: "识别路由器品牌并给出最优 5GHz 信道方案，同时可导出脱敏诊断包交由 AI 深度排查。",
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.step}
                  className="glass-card glass-card-hover flex flex-col justify-between rounded-2xl p-4"
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-white/8 bg-black/25">
                        <Icon className={`h-4 w-4 ${item.tone}`} />
                      </div>
                      <span className="font-mono-num text-[11px] font-medium text-zinc-500">
                        {item.step}
                      </span>
                    </div>
                    <div className="mt-3 text-[13.5px] font-semibold text-zinc-100">{item.title}</div>
                    <p className="mt-1.5 text-[12px] leading-relaxed text-zinc-400">{item.desc}</p>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Quiet Diagnostic Scope Footer */}
          <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3 text-[11.5px] text-zinc-400">
            <span className="font-medium text-zinc-300">覆盖检测项</span>
            <div className="flex flex-wrap items-center gap-2 font-mono-num text-[11px]">
              {["2.4G / 5GHz 频宽", "5GHz 邻频柱状图", "网关 · 公网 · VPS 归因", "TUN 零改动验真"].map(
                (label) => (
                  <span
                    key={label}
                    className="rounded-lg border border-white/8 bg-black/25 px-2.5 py-1 text-zinc-300"
                  >
                    {label}
                  </span>
                )
              )}
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Row 2: 4 Clean KPI Cards */}
          <div className="grid grid-cols-4 gap-3.5">
            <div className="glass-card glass-card-hover rounded-2xl p-3.5">
              <div className="flex items-center justify-between text-[11.5px] text-zinc-400">
                <span>频段信道</span>
                <span className="shrink-0 whitespace-nowrap rounded bg-white/6 px-1.5 py-0.5 font-mono-num text-[11px] text-zinc-300">
                  {report.radio.channelWidthMhz ? `${report.radio.channelWidthMhz}MHz` : "--"}
                </span>
              </div>
              <div className="mt-2 flex items-baseline gap-1.5 font-mono-num">
                <span
                  className={`text-[22px] font-semibold leading-none ${
                    report.radio.band === "2.4GHz" ? "text-rose-300" : "text-emerald-300"
                  }`}
                >
                  {report.radio.band}
                </span>
                <span className="text-[13px] font-medium text-zinc-300">
                  CH {report.radio.channel ?? "--"}
                </span>
              </div>
            </div>

            <div className="glass-card glass-card-hover rounded-2xl p-3.5">
              <div className="flex items-center justify-between text-[11.5px] text-zinc-400">
                <span>信号 SNR</span>
                <Radio className="h-3.5 w-3.5 text-emerald-400" />
              </div>
              <div className="mt-2 flex items-baseline justify-between font-mono-num">
                <div className="flex items-baseline gap-1">
                  <span className="text-[22px] font-semibold leading-none text-zinc-100">
                    {report.radio.snrDb ?? "--"}
                  </span>
                  <span className="text-[12px] text-zinc-400">dB</span>
                </div>
                <span className="text-[11px] text-zinc-500">
                  {report.radio.rssiDbm ?? "--"} dBm
                </span>
              </div>
            </div>

            <div className="glass-card glass-card-hover rounded-2xl p-3.5">
              <div className="flex items-center justify-between text-[11.5px] text-zinc-400">
                <span>协商速率</span>
                <span className="font-mono-num text-[11px] text-zinc-500">
                  {report.radio.phyMode?.replace("802.11", "Wi-Fi ") ?? "--"}
                </span>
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
                <span
                  className={`font-mono-num text-[11px] ${
                    report.wifiServiceRank === 1 ? "text-emerald-400" : "text-amber-400"
                  }`}
                >
                  顺位 #{report.wifiServiceRank ?? "--"}
                </span>
              </div>
              <div className="mt-2 flex items-baseline justify-between font-mono-num">
                <div className="flex items-baseline gap-1">
                  <span className="text-[22px] font-semibold leading-none text-zinc-100">
                    {gwHop?.avgMs != null ? gwHop.avgMs : "--"}
                  </span>
                  <span className="text-[12px] text-zinc-400">ms</span>
                </div>
                <span className="text-[11px] text-zinc-500">
                  ±{gwHop?.jitterMs ?? "--"}ms
                </span>
              </div>
            </div>
          </div>

          {/* Row 3: Balanced 6:6 Grid — Latency Ladder & 5GHz Channels + RPM */}
          <div className="grid grid-cols-12 items-stretch gap-3.5">
            {/* Latency Ladder */}
            <div className="glass-card col-span-6 flex flex-col justify-between rounded-2xl p-4">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                  <Activity className="h-4 w-4 text-sky-400" />
                  全链路延迟阶梯
                </div>
                <span className="text-[11.5px] text-zinc-500">均值 / 抖动</span>
              </div>

              <div className="space-y-2.5">
                {report.hops.map((hop) => {
                  const pct = Math.max(5, Math.min(100, Math.round(((hop.avgMs ?? 0) / maxHopMs) * 100)));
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
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-[12.5px] font-medium text-zinc-100">{hop.label}</span>
                          <span className="shrink-0 font-mono-num text-[11px] text-zinc-500">{hop.target}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-3 whitespace-nowrap font-mono-num text-[12px]">
                          <strong className="text-zinc-100">
                            {hop.avgMs != null ? `${hop.avgMs}ms` : "--"}
                          </strong>
                          <span className={(hop.jitterMs ?? 0) > 8 && hop.key === "gateway" ? "text-rose-300" : "text-emerald-300"}>
                            ±{hop.jitterMs ?? "--"}ms
                          </span>
                        </div>
                      </div>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/8">
                        <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}

                {snapshot?.rttMs != null && (
                  <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.06] px-3.5 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-medium text-emerald-200">
                        跨洋 VPS（直测）
                      </span>
                      <div className="flex shrink-0 items-center gap-3 whitespace-nowrap font-mono-num text-[12px]">
                        <strong className="text-emerald-300">{Math.round(snapshot.rttMs)}ms</strong>
                        <span className="text-zinc-400">±{snapshot.jitterMs}ms</span>
                      </div>
                    </div>
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/8">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-teal-300"
                        style={{ width: `${Math.max(8, Math.min(100, Math.round((snapshot.rttMs / maxHopMs) * 100)))}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* 5GHz Channels + Integrated Bufferbloat RPM */}
            <div className="glass-card col-span-6 flex flex-col justify-between rounded-2xl p-4">
              <div>
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                    <Sparkles className="h-4 w-4 text-sky-400" />
                    5GHz 信道热力
                  </div>
                  {report.recommendedChannel && (
                    <span className="shrink-0 whitespace-nowrap rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-0.5 font-mono-num text-[11px] text-emerald-300">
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
                      <div key={block.bandLabel} className="rounded-xl border border-white/6 bg-black/25 px-3.5 py-2.5">
                        <div className="flex items-center justify-between gap-2 text-[12px]">
                          <div className="flex min-w-0 items-center gap-1.5 font-medium text-zinc-200">
                            <span className="truncate">{block.bandLabel}</span>
                            {block.isCurrent && (
                              <span className="shrink-0 whitespace-nowrap rounded bg-sky-500/20 px-1.5 py-0.5 text-[10.5px] text-sky-300">
                                当前
                              </span>
                            )}
                            {block.recommended && (
                              <span className="shrink-0 whitespace-nowrap rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10.5px] text-emerald-300">
                                优选
                              </span>
                            )}
                          </div>
                          <span className="shrink-0 whitespace-nowrap font-mono-num text-[11.5px] text-zinc-400">
                            {block.neighborCount} 邻居
                            {block.coChannelStrong > 0 ? ` · ${block.coChannelStrong} 强源` : ""}
                          </span>
                        </div>
                        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/8">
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

              {/* Clean Integrated Bufferbloat / RPM Footer */}
              <div className="mt-3 border-t border-white/8 pt-3">
                <div className="flex items-center justify-between gap-3 rounded-xl border border-white/7 bg-black/25 px-3.5 py-2.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <Gauge className="h-4 w-4 shrink-0 text-amber-400" />
                    {report.bufferbloat ? (
                      <div className="flex flex-wrap items-center gap-2.5 font-mono-num text-[12px]">
                        <span className="font-semibold text-emerald-300">
                          ↓{report.bufferbloat.downlinkMbps ?? "--"} / ↑{report.bufferbloat.uplinkMbps ?? "--"} Mbps
                        </span>
                        <span className="font-semibold text-amber-300">
                          {report.bufferbloat.rpm ?? "--"} RPM
                        </span>
                      </div>
                    ) : (
                      <span className="truncate text-[12px] text-zinc-400">
                        吞吐与 Bufferbloat（未压测）
                      </span>
                    )}
                  </div>
                  <button
                    onClick={() => onRunDiag(true)}
                    disabled={busy}
                    className="shrink-0 whitespace-nowrap rounded-lg border border-amber-500/30 bg-amber-500/12 px-2.5 py-1 text-[11.5px] font-medium text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-50"
                  >
                    {report.bufferbloat ? "重测 RPM" : "测 RPM"}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Row 4: Balanced 6:6 Grid — Findings & Router Guide */}
          <div className="grid grid-cols-12 items-stretch gap-3.5">
            <div className="glass-card col-span-6 flex flex-col justify-between rounded-2xl p-4">
              <div>
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                    <Wrench className="h-4 w-4 text-amber-400" />
                    诊断与快捷修复
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      onClick={() => onRunSafeFix("prioritize_wifi")}
                      disabled={busy}
                      className="whitespace-nowrap rounded-lg border border-white/10 bg-white/6 px-2 py-1 text-[11px] text-zinc-300 transition hover:bg-white/12 disabled:opacity-50"
                    >
                      置顶
                    </button>
                    <button
                      onClick={() => onRunSafeFix("reconnect_5ghz")}
                      disabled={busy}
                      className="whitespace-nowrap rounded-lg border border-white/10 bg-white/6 px-2 py-1 text-[11px] text-zinc-300 transition hover:bg-white/12 disabled:opacity-50"
                    >
                      拉回 5G
                    </button>
                    <button
                      onClick={() => onRunSafeFix("flush_dns_cache")}
                      disabled={busy}
                      className="whitespace-nowrap rounded-lg border border-white/10 bg-white/6 px-2 py-1 text-[11px] text-zinc-300 transition hover:bg-white/12 disabled:opacity-50"
                    >
                      清缓存
                    </button>
                  </div>
                </div>

                <div className="space-y-2.5">
                  {report.findings.map((item) => (
                    <div
                      key={`${item.code}-${item.title}`}
                      className="rounded-xl border border-white/7 bg-black/25 px-3.5 py-3"
                      title={`${item.evidence} · ${item.action}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={`shrink-0 whitespace-nowrap rounded-md border px-2 py-0.5 font-mono-num text-[11px] font-semibold ${severityStyle(
                              item.severity
                            )}`}
                          >
                            {item.severity}
                          </span>
                          <span className="truncate text-[13px] font-semibold text-zinc-100">
                            {item.title}
                          </span>
                        </div>
                        {item.code === "BAND_24GHZ_FALLBACK" && (
                          <button
                            onClick={() => onRunSafeFix("reconnect_5ghz")}
                            disabled={busy}
                            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-emerald-500 px-2.5 py-1 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
                          >
                            <RefreshCw className="h-3 w-3" />
                            拉回 5G
                          </button>
                        )}
                        {item.code === "SERVICE_ORDER" && (
                          <button
                            onClick={() => onRunSafeFix("prioritize_wifi")}
                            disabled={busy}
                            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-emerald-500 px-2.5 py-1 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
                          >
                            <ArrowUpCircle className="h-3 w-3" />
                            置顶
                          </button>
                        )}
                        {(item.code === "CO_CHANNEL_CONGESTION" || item.code === "WIDTH_80_CAP") && (
                          <button
                            onClick={handleOpenRouter}
                            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-1 text-[11.5px] font-medium text-emerald-200 transition hover:bg-emerald-500/25"
                          >
                            <ExternalLink className="h-3 w-3" />
                            去调优
                          </button>
                        )}
                      </div>
                      <div className="mt-1.5 truncate text-[12px] text-zinc-400">
                        {item.action}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="col-span-6">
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
