import React, { useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowUpCircle,
  Bot,
  Check,
  CheckCircle2,
  Gauge,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wifi,
  Zap,
} from "lucide-react";
import type { LocalWifiReport, TelemetrySnapshot } from "../types/telemetry";
import { GaugeRing } from "../components/GaugeRing";
import { buildWifiOptimizePrompt } from "../lib/diagnostic";
import { copyText } from "../lib/clipboard";

interface WifiDoctorTabProps {
  report: LocalWifiReport | null;
  snapshot: TelemetrySnapshot | null;
  isRunningDiag: boolean;
  isRunningFix: boolean;
  onRunDiag: (includeSpeedTest: boolean) => void;
  onRunSafeFix: (action: "prioritize_wifi" | "reconnect_5ghz") => void;
  onToast: (msg: string) => void;
}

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
  snapshot,
  isRunningDiag,
  isRunningFix,
  onRunDiag,
  onRunSafeFix,
  onToast,
}) => {
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const handleCopyPrompt = async () => {
    const prompt = buildWifiOptimizePrompt(report, snapshot);
    if (!(await copyText(prompt))) {
      onToast("复制失败，请先点击窗口后重试");
      return;
    }
    setCopiedPrompt(true);
    onToast("已复制脱敏 Wi-Fi AI 调优包（内置 AI 风控零改动红线）");
    setTimeout(() => setCopiedPrompt(false), 2000);
  };

  const maxNeighbors = Math.max(
    1,
    ...(report?.congestion5ghz.map((b) => b.neighborCount) ?? [1])
  );
  const tunOnline = report?.tunActive ?? Boolean(snapshot?.localShield.tunEnabled);

  return (
    <div className="space-y-4">
      {/* Top Hero & Controls */}
      <div className="glass-card rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <GaugeRing
              value={report ? report.score : 0}
              label="Wi-Fi 健康分"
              size={84}
              invertColor
            />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-[15px] font-semibold text-zinc-100">
                  本机 Wi-Fi 深度医生
                </h3>
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-0.5 text-[10.5px] font-medium text-emerald-300">
                  <ShieldCheck className="h-3 w-3" />
                  {tunOnline ? "TUN 在线 · AI 风控 0 影响" : "只读串行 · 零风控改动"}
                </span>
              </div>
              <p className="mt-1.5 text-[12px] text-zinc-400">
                严格串行排查射频、5GHz 信道拥堵、网关抖动与 Bufferbloat，一眼区分「本机 Wi-Fi 瓶颈」与「跨洋 VPS 波动」
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleCopyPrompt}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/6 px-3 py-2 text-[12px] font-medium text-zinc-200 transition hover:bg-white/12"
            >
              {copiedPrompt ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Bot className="h-3.5 w-3.5 text-sky-400" />
              )}
              {copiedPrompt ? "已复制" : "复制 AI 调优包"}
            </button>

            <button
              onClick={() => onRunDiag(false)}
              disabled={isRunningDiag || isRunningFix}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/15 px-3.5 py-2 text-[12px] font-medium text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isRunningDiag ? "animate-spin" : ""}`} />
              {isRunningDiag ? "串行体检中..." : "快速体检"}
            </button>

            <button
              onClick={() => onRunDiag(true)}
              disabled={isRunningDiag || isRunningFix}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-[12px] font-medium text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
              title="完整串行体检并追加 Apple networkQuality / 吞吐与 Bufferbloat RPM 测试（约 20–30 秒）"
            >
              <Zap className={`h-3.5 w-3.5 ${isRunningDiag ? "animate-pulse" : ""}`} />
              深度体检 + RPM
            </button>
          </div>
        </div>

        {/* Attribution Verdict Banner */}
        {report && (
          <div
            className={`mt-4 flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-[12px] ${attributionStyle(
              report.attributionSource
            )}`}
          >
            {report.attributionSource === "optimal" ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            ) : (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            )}
            <div className="leading-relaxed">
              <span className="font-semibold">卡顿归因：</span>
              {report.attribution}
            </div>
          </div>
        )}
      </div>

      {report?.error && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-amber-500/25 bg-amber-500/10 p-4 text-[12px] text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div>{report.error}</div>
        </div>
      )}

      {!report ? (
        <div className="glass-card rounded-2xl p-10 text-center">
          <Wifi className="mx-auto h-8 w-8 text-emerald-400/80" />
          <p className="mt-3 text-[13.5px] font-medium text-zinc-200">
            点击上方「快速体检」或「深度体检 + RPM」开始严格串行诊断
          </p>
          <p className="mt-1.5 text-[12px] text-zinc-400">
            全程不关代理 TUN、不改节点与系统 DNS，绝不影响 Claude / ChatGPT / Gemini 等海外 AI 风控环境
          </p>
        </div>
      ) : (
        <>
          {/* Row 2: RF Radio Status + 5GHz Congestion */}
          <div className="grid grid-cols-12 gap-4">
            <div className="glass-card col-span-7 rounded-2xl p-5">
              <div className="mb-3.5 flex items-center justify-between">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                  <Radio className="h-4 w-4 text-emerald-400" />
                  Wi-Fi 射频与第一跳参数
                </div>
                <span className="font-mono-num text-[11px] text-zinc-500">
                  接口 {report.radio.interface} · 网关 {report.gatewayIp ?? "--"}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div className="rounded-xl border border-white/7 bg-black/30 p-3">
                  <div className="text-[11px] text-zinc-500">频段与信道</div>
                  <div className="mt-1 flex items-center gap-1.5 font-mono-num text-[14px] font-semibold text-zinc-100">
                    <span
                      className={
                        report.radio.band === "2.4GHz" ? "text-rose-300" : "text-emerald-300"
                      }
                    >
                      {report.radio.band}
                    </span>
                    <span className="text-zinc-400">·</span>
                    <span>CH {report.radio.channel ?? "--"}</span>
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-zinc-500">
                    {report.radio.isDfs ? "DFS 雷达避让信道" : report.radio.band === "2.4GHz" ? "⚠ 易拥堵/掉速" : "非 DFS 信道"}
                  </div>
                </div>

                <div className="rounded-xl border border-white/7 bg-black/30 p-3">
                  <div className="text-[11px] text-zinc-500">频宽与协议</div>
                  <div className="mt-1 font-mono-num text-[14px] font-semibold text-zinc-100">
                    {report.radio.channelWidthMhz ? `${report.radio.channelWidthMhz} MHz` : "--"}
                  </div>
                  <div className="mt-0.5 truncate font-mono-num text-[10.5px] text-zinc-500">
                    {report.radio.phyMode ?? "未知 PHY"}
                  </div>
                </div>

                <div className="rounded-xl border border-white/7 bg-black/30 p-3">
                  <div className="text-[11px] text-zinc-500">信号 / 底噪 / SNR</div>
                  <div className="mt-1 font-mono-num text-[14px] font-semibold text-zinc-100">
                    {report.radio.snrDb != null ? `${report.radio.snrDb} dB` : "--"}
                  </div>
                  <div className="mt-0.5 font-mono-num text-[10.5px] text-zinc-500">
                    {report.radio.rssiDbm ?? "--"} / {report.radio.noiseDbm ?? "--"} dBm
                  </div>
                </div>

                <div className="rounded-xl border border-white/7 bg-black/30 p-3">
                  <div className="text-[11px] text-zinc-500">物理协商速率</div>
                  <div className="mt-1 font-mono-num text-[14px] font-semibold text-sky-300">
                    {report.radio.txRateMbps != null
                      ? `${Math.round(report.radio.txRateMbps)} Mbps`
                      : "--"}
                  </div>
                  <div className="mt-0.5 font-mono-num text-[10.5px] text-zinc-500">
                    {report.radio.mcsIndex != null ? `MCS ${report.radio.mcsIndex}` : "协商速率"}
                  </div>
                </div>

                <div className="rounded-xl border border-white/7 bg-black/30 p-3">
                  <div className="text-[11px] text-zinc-500">Wi-Fi 服务顺位</div>
                  <div className="mt-1 font-mono-num text-[14px] font-semibold text-zinc-100">
                    {report.wifiServiceRank != null ? (
                      <span
                        className={
                          report.wifiServiceRank === 1 ? "text-emerald-300" : "text-amber-300"
                        }
                      >
                        第 {report.wifiServiceRank} 位
                      </span>
                    ) : (
                      "--"
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-[10.5px] text-zinc-500">
                    {report.wifiServiceRank === 1 ? "已置顶最优" : report.serviceOrder[0] ? `首位：${report.serviceOrder[0]}` : "默认顺序"}
                  </div>
                </div>

                <div className="rounded-xl border border-white/7 bg-black/30 p-3">
                  <div className="text-[11px] text-zinc-500">AI 代理保护状态</div>
                  <div className="mt-1 font-mono-num text-[13.5px] font-semibold text-emerald-300">
                    {tunOnline ? "TUN 锁定" : "未接管"}
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-zinc-500">
                    出口 IP 零改动
                  </div>
                </div>
              </div>

              {/* Zero-AI-Risk Quick Actions */}
              {(report.radio.band === "2.4GHz" || (report.wifiServiceRank ?? 1) > 1) && (
                <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.06] px-3.5 py-2.5">
                  <span className="text-[11.5px] text-emerald-200">
                    检测到本机零风控可一键修复项（执行后自动校验 TUN 隧道在线）：
                  </span>
                  <div className="flex items-center gap-2">
                    {report.radio.band === "2.4GHz" && (
                      <button
                        onClick={() => onRunSafeFix("reconnect_5ghz")}
                        disabled={isRunningFix || isRunningDiag}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-[11.5px] font-medium text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
                      >
                        <RefreshCw className={`h-3 w-3 ${isRunningFix ? "animate-spin" : ""}`} />
                        安全重连 5GHz
                      </button>
                    )}
                    {(report.wifiServiceRank ?? 1) > 1 && (
                      <button
                        onClick={() => onRunSafeFix("prioritize_wifi")}
                        disabled={isRunningFix || isRunningDiag}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/20 px-3 py-1.5 text-[11.5px] font-medium text-emerald-200 transition hover:bg-emerald-500/30 disabled:opacity-50"
                      >
                        <ArrowUpCircle className="h-3.5 w-3.5" />
                        置顶 Wi-Fi 优先级
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* 5GHz Congestion Analysis */}
            <div className="glass-card col-span-5 flex flex-col justify-between rounded-2xl p-5">
              <div>
                <div className="mb-3.5 flex items-center justify-between">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                    <Sparkles className="h-4 w-4 text-sky-400" />
                    周边 5GHz 信道拥堵
                  </div>
                  {report.recommendedChannel && (
                    <span className="rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 font-mono-num text-[10.5px] text-emerald-300">
                      推荐 {report.recommendedChannel}
                    </span>
                  )}
                </div>

                <div className="space-y-3">
                  {report.congestion5ghz.map((block) => {
                    const pct = Math.min(100, Math.round((block.neighborCount / maxNeighbors) * 100));
                    const barColor =
                      block.coChannelStrong > 0 || block.neighborCount >= 4
                        ? "bg-rose-500/80"
                        : block.neighborCount >= 2
                          ? "bg-amber-400/80"
                          : "bg-emerald-400/85";
                    return (
                      <div
                        key={block.bandLabel}
                        className="rounded-xl border border-white/7 bg-black/25 p-3"
                      >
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
                            {block.coChannelStrong > 0 ? ` · ${block.coChannelStrong} 强干扰` : ""}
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

              <div className="mt-3 text-[11px] leading-relaxed text-zinc-500">
                提示：切 52–64 DFS 信道后需等 60–90s 雷达检测，若双频合一导致掉回 2.4GHz，可点击左侧「安全重连 5GHz」。
              </div>
            </div>
          </div>

          {/* Row 3: Serial Ping Ladder + Bufferbloat / RPM */}
          <div className="grid grid-cols-12 gap-4">
            <div className="glass-card col-span-7 rounded-2xl p-5">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                  <Activity className="h-4 w-4 text-sky-400" />
                  严格串行延迟阶梯（对比 VPS 跨洋直测）
                </div>
                <span className="text-[11px] text-zinc-500">逐跳串行 · 零并发污染</span>
              </div>

              <div className="space-y-2">
                {report.hops.map((hop) => (
                  <div
                    key={hop.key}
                    className="flex items-center justify-between rounded-xl border border-white/6 bg-black/30 px-3.5 py-2.5"
                  >
                    <div>
                      <div className="text-[12.5px] font-medium text-zinc-100">{hop.label}</div>
                      <div className="font-mono-num text-[10.5px] text-zinc-500">
                        {hop.target} · {hop.received}/{hop.sent} 包
                      </div>
                    </div>
                    <div className="flex items-center gap-3.5 font-mono-num text-[12px]">
                      <span className="text-zinc-400">
                        均值 <strong className="text-zinc-100">{hop.avgMs != null ? `${hop.avgMs}ms` : "--"}</strong>
                      </span>
                      <span className="text-zinc-400">
                        峰值 <strong className="text-amber-300">{hop.maxMs != null ? `${hop.maxMs}ms` : "--"}</strong>
                      </span>
                      <span className="text-zinc-400">
                        抖动{" "}
                        <strong
                          className={
                            (hop.jitterMs ?? 0) > 8 && hop.key === "gateway"
                              ? "text-rose-300"
                              : "text-emerald-300"
                          }
                        >
                          ±{hop.jitterMs != null ? `${hop.jitterMs}ms` : "--"}
                        </strong>
                      </span>
                      <span
                        className={
                          hop.lossPct > 0 ? "text-rose-300" : "text-zinc-500"
                        }
                      >
                        丢包 {hop.lossPct}%
                      </span>
                    </div>
                  </div>
                ))}

                {snapshot?.rttMs != null && (
                  <div className="flex items-center justify-between rounded-xl border border-emerald-500/20 bg-emerald-500/[0.06] px-3.5 py-2.5">
                    <div>
                      <div className="text-[12.5px] font-medium text-emerald-200">
                        当前海外 VPS（物理网卡直测）
                      </div>
                      <div className="text-[10.5px] text-zinc-400">
                        绕过 TUN 直测跨洋 TCP 握手，用于对照排除本机 Wi-Fi 干扰
                      </div>
                    </div>
                    <div className="flex items-center gap-3.5 font-mono-num text-[12px]">
                      <span className="text-zinc-300">
                        RTT <strong className="text-emerald-300">{Math.round(snapshot.rttMs)}ms</strong>
                      </span>
                      <span className="text-zinc-400">
                        抖动 <strong className="text-zinc-100">±{snapshot.jitterMs}ms</strong>
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Bufferbloat / RPM Card */}
            <div className="glass-card col-span-5 rounded-2xl p-5">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                  <Gauge className="h-4 w-4 text-amber-400" />
                  吞吐与 Bufferbloat (RPM)
                </div>
                {report.bufferbloat?.responsivenessGrade && (
                  <span className="rounded-full border border-white/10 bg-white/6 px-2.5 py-0.5 font-mono-num text-[11px] text-zinc-200">
                    {report.bufferbloat.responsivenessGrade}
                  </span>
                )}
              </div>

              {report.bufferbloat ? (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="rounded-xl border border-white/7 bg-black/30 p-3">
                      <div className="text-[11px] text-zinc-500">下行吞吐</div>
                      <div className="mt-1 font-mono-num text-[15px] font-semibold text-emerald-300">
                        {report.bufferbloat.downlinkMbps != null
                          ? `${report.bufferbloat.downlinkMbps} Mbps`
                          : "--"}
                      </div>
                    </div>
                    <div className="rounded-xl border border-white/7 bg-black/30 p-3">
                      <div className="text-[11px] text-zinc-500">上行吞吐</div>
                      <div className="mt-1 font-mono-num text-[15px] font-semibold text-sky-300">
                        {report.bufferbloat.uplinkMbps != null
                          ? `${report.bufferbloat.uplinkMbps} Mbps`
                          : "--"}
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="rounded-xl border border-white/7 bg-black/30 p-3">
                      <div className="text-[11px] text-zinc-500">空载 → 满载延迟</div>
                      <div className="mt-1 font-mono-num text-[13px] font-semibold text-zinc-100">
                        {report.bufferbloat.idleLatencyMs ?? "--"}ms →{" "}
                        {report.bufferbloat.loadedLatencyMs ?? "--"}ms
                      </div>
                    </div>
                    <div className="rounded-xl border border-white/7 bg-black/30 p-3">
                      <div className="text-[11px] text-zinc-500">负载响应 RPM</div>
                      <div className="mt-1 font-mono-num text-[15px] font-semibold text-amber-300">
                        {report.bufferbloat.rpm != null ? `${report.bufferbloat.rpm} RPM` : "--"}
                      </div>
                    </div>
                  </div>
                  <div className="truncate font-mono-num text-[10.5px] text-zinc-500">
                    通道：{report.bufferbloat.interfaceName ?? "default"}
                    {report.bufferbloat.interfaceName?.startsWith("utun")
                      ? "（经代理隧道端到端）"
                      : "（本地网卡直出）"}
                    {report.bufferbloat.testEndpoint ? ` · ${report.bufferbloat.testEndpoint}` : ""}
                  </div>
                </div>
              ) : (
                <div className="flex h-[156px] flex-col items-center justify-center rounded-xl border border-dashed border-white/10 bg-black/25 px-4 text-center">
                  <p className="text-[12px] text-zinc-400">
                    快速体检默认跳过测速（零带宽打扰）
                  </p>
                  <p className="mt-1 text-[11px] text-zinc-500">
                    点击右上角「深度体检 + RPM」串行检测真实吞吐与负载延迟
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Row 4: P0 / P1 / P2 Findings & Zero-AI-Risk Action Plan */}
          <div className="glass-card rounded-2xl p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="text-[13px] font-semibold text-zinc-100">
                P0 / P1 / P2 降速元凶与零风控优化建议
              </div>
              <span className="text-[11px] text-zinc-500">
                不关 TUN · 不改代理节点 · 不改 WAN/IPv6 · 不重启路由器
              </span>
            </div>

            <div className="space-y-2.5">
              {report.findings.map((item) => (
                <div
                  key={`${item.code}-${item.title}`}
                  className="rounded-xl border border-white/7 bg-black/30 p-3.5"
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
                      <span className="text-[13px] font-medium text-zinc-100">{item.title}</span>
                    </div>
                    {item.aiRiskSafe && (
                      <span className="text-[10.5px] text-emerald-400">
                        ✓ AI 风控零影响
                      </span>
                    )}
                  </div>
                  <div className="mt-1.5 font-mono-num text-[11.5px] text-zinc-400">
                    铁证：{item.evidence}
                  </div>
                  <div className="mt-1 text-[12px] leading-relaxed text-zinc-300">
                    建议：{item.action}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
