import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  Copy,
  Cpu,
  Globe,
  KeyRound,
  QrCode,
  Radar,
  Radio,
  ShieldCheck,
  Wifi,
} from "lucide-react";
import type {
  IpCareReport,
  NodeConfig,
  TelemetrySnapshot,
} from "../types/telemetry";
import { SparklineChart } from "../components/SparklineChart";
import { GaugeRing } from "../components/GaugeRing";
import {
  daysUntilReset,
  forecastCycleUsage,
  formatBytes,
  formatSpeed,
  formatSpeedInline,
  formatUptime,
} from "../lib/format";
import { useTransientFlag } from "../hooks/useTransientFlag";
import { copyText } from "../lib/clipboard";
import { describePanelTransport, ipCareScore } from "../lib/diagnostic";
import { summarizeQuota } from "../lib/quota";

interface OverviewTabProps {
  node: NodeConfig;
  snapshot: TelemetrySnapshot | null;
  ipCareReport?: IpCareReport | null;
  onOpenIpCare: () => void;
  onShowQr: (title: string, url: string) => void;
  onToast: (msg: string) => void;
}

function ipCareFooterBadge(report?: IpCareReport | null): { label: string; cls: string; title: string } {
  if (!report || ipCareScore(report) === null) {
    return {
      label: report ? "IP 养护 · 未知" : "IP 养护 · 待检",
      cls: "border-white/10 bg-white/6 text-zinc-300 hover:bg-white/12",
      title: report ? "本次体检无有效评分，点击查看详情" : "点击前往「IP 养护」执行纯净度与地区一致性体检",
    };
  }
  if (report.googleRadar.status === "cn_locked") {
    return {
      label: "⚠ 地区异常",
      cls: "border-rose-500/35 bg-rose-500/12 text-rose-300 hover:bg-rose-500/20",
      title: `检测到 Google/YouTube 地区判定为 CN · 纯净分 ${report.score}/100，点击前往纠偏`,
    };
  }
  if (report.riskLevel === "high" || report.dnsblListed > 0) {
    return {
      label: `IP 高危 · ${report.score}分`,
      cls: "border-rose-500/35 bg-rose-500/12 text-rose-300 hover:bg-rose-500/20",
      title: `IP 纯净分 ${report.score}/100（黑名单命中 ${report.dnsblListed} 项），点击查看详情`,
    };
  }
  if (report.riskLevel === "watch" || report.googleRadar.status === "drifted") {
    return {
      label: `IP 关注 · ${report.score}分`,
      cls: "border-amber-500/35 bg-amber-500/12 text-amber-300 hover:bg-amber-500/20",
      title: `IP 纯净分 ${report.score}/100，存在波动项，点击查看详情`,
    };
  }
  const region = report.countryCode ? `${report.countryCode} ` : "";
  const tag = report.isDualIsp ? "双ISP" : "IP";
  return {
    label: `${region}${tag} · ${report.score}分`,
    cls: "border-emerald-500/30 bg-emerald-500/12 text-emerald-300 hover:bg-emerald-500/20",
    title: `IP 纯净健康 · ${report.asn ?? ""} · 点击进入 IP 养护雷达`,
  };
}

export const OverviewTab: React.FC<OverviewTabProps> = ({
  node,
  snapshot,
  ipCareReport,
  onOpenIpCare,
  onShowQr,
  onToast,
}) => {
  const [source, setSource] = useState<"local" | "vps">("local");
  const [copied, flashCopied] = useTransientFlag(1800, node.id);

  const useLocal = source === "local" && Boolean(snapshot?.localShield.mihomoConnected);
  const vpsPanelOffline =
    !useLocal &&
    Boolean(snapshot?.xui.panelTransport && snapshot.xui.panelTransport !== "none") &&
    !snapshot?.xui.connected;
  const downBps = useLocal
    ? snapshot?.localShield.localDownBps ?? 0
    : snapshot?.xui.netDownBps ?? 0;
  const upBps = useLocal
    ? snapshot?.localShield.localUpBps ?? 0
    : snapshot?.xui.netUpBps ?? 0;

  const downFmt = vpsPanelOffline ? { value: "离线", unit: "" } : formatSpeed(downBps);
  const upFmt = vpsPanelOffline ? { value: "--", unit: "" } : formatSpeed(upBps);

  const speedSeries = useMemo(
    () =>
      (snapshot?.history ?? []).flatMap((pt) =>
        !useLocal && pt.xuiConnected === false
          ? []
          : [
              {
                ts: pt.ts,
                primary: useLocal ? pt.localDownBps : pt.vpsDownBps,
                secondary: useLocal ? pt.localUpBps : pt.vpsUpBps,
              },
            ]
      ),
    [snapshot?.history, useLocal]
  );

  const xui = snapshot?.xui;
  const memPct = xui && xui.memTotal > 0 ? (xui.memUsed / xui.memTotal) * 100 : 0;
  const swapPct = xui && xui.swapTotal > 0 ? (xui.swapUsed / xui.swapTotal) * 100 : 0;
  const diskPct = xui && xui.diskTotal > 0 ? (xui.diskUsed / xui.diskTotal) * 100 : 0;

  const quota = summarizeQuota(node, snapshot?.clients ?? [], xui);
  const forecast = quota.canForecast ? forecastCycleUsage(quota.usedBytes, quota.totalBytes, quota.resetDay) : null;
  const quotaPct = quota.totalBytes > 0 ? Math.min(100, 100 * quota.usedBytes / quota.totalBytes) : 0;
  const transport = describePanelTransport(xui?.panelTransport);
  const ipCareBadge = ipCareFooterBadge(ipCareReport);

  const subUrl = snapshot?.clients[0]?.subUrl || node.subUrl;

  const handleCopySub = async () => {
    if (!subUrl) {
      onToast("当前节点未配置订阅链接");
      return;
    }
    if (!(await copyText(subUrl))) {
      onToast("复制失败，请先点击窗口后重试");
      return;
    }
    flashCopied();
    onToast("万能订阅链接已复制到剪贴板");
  };

  return (
    <div className="space-y-3">
      {/* Row 1: Hero Throughput + Health Radar */}
      <div className="grid grid-cols-12 gap-3.5">
        <div className="glass-card glass-card-hover col-span-8 rounded-2xl p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2 text-[12px] font-medium text-zinc-400">
                <Radio className="h-3.5 w-3.5 text-emerald-400" />
                实时吞吐
              </div>
              <div className="mt-1.5 flex items-baseline gap-5">
                <div className="flex items-baseline gap-1.5 font-mono-num">
                  <ArrowDown className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="text-[28px] font-semibold leading-none tracking-tight text-zinc-50">
                    {downFmt.value}
                  </span>
                  <span className="text-[11.5px] text-zinc-400">{downFmt.unit}</span>
                </div>
                <div className="flex items-baseline gap-1.5 font-mono-num">
                  <ArrowUp className="h-3.5 w-3.5 text-sky-400" />
                  <span className="text-[18px] font-semibold leading-none text-zinc-200">
                    {upFmt.value}
                  </span>
                  <span className="text-[11px] text-zinc-500">{upFmt.unit}</span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1 rounded-xl border border-white/8 bg-black/35 p-1 text-[11.5px]">
              <button
                onClick={() => setSource("local")}
                className={`rounded-lg px-2.5 py-1 font-medium transition ${
                  source === "local"
                    ? "bg-white/12 text-zinc-100"
                    : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                本机
              </button>
              <button
                onClick={() => setSource("vps")}
                className={`rounded-lg px-2.5 py-1 font-medium transition ${
                  source === "vps"
                    ? "bg-white/12 text-zinc-100"
                    : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                VPS
              </button>
            </div>
          </div>

          <div className="mt-2.5">
            <SparklineChart
              data={speedSeries}
              height={186}
              formatValue={formatSpeedInline}
            />
          </div>

          <div className="mt-2.5 flex items-center justify-between border-t border-white/6 pt-2.5 text-[11px] text-zinc-400">
            <div className="flex items-center gap-4 font-mono-num">
              <span>
                累计发送{" "}
                {formatBytes(
                  useLocal
                    ? snapshot?.localShield.localUpTotal ?? 0
                    : xui?.netSentTotal ?? 0
                )}
              </span>
              <span>
                累计接收{" "}
                {formatBytes(
                  useLocal
                    ? snapshot?.localShield.localDownTotal ?? 0
                    : xui?.netRecvTotal ?? 0
                )}
              </span>
            </div>
            <div className="font-mono-num text-zinc-500">
              {useLocal
                ? `代理 ${snapshot?.localShield.proxyConnections ?? 0} · 直连 ${snapshot?.localShield.directConnections ?? 0}`
                : `TCP ${xui?.tcpCount ?? 0} · UDP ${xui?.udpCount ?? 0}`}
            </div>
          </div>
        </div>

        {/* Health Score & RTT Card */}
        <div className="glass-card glass-card-hover col-span-4 flex flex-col justify-between rounded-2xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-zinc-400">
              节点健康
            </span>
            <span className="font-mono-num text-[11px] text-zinc-500">
              {node.panelUrl ? `Xray ${xui?.xrayVersion || "Reality"}` : "轻量化观测"}
            </span>
          </div>

          <div className="my-1 flex justify-center">
            <GaugeRing
              value={snapshot?.healthScore ?? 0}
              label={
                (snapshot?.healthScore ?? 0) >= 85
                  ? "健康稳定"
                  : (snapshot?.healthScore ?? 0) >= 60
                    ? "轻微波动"
                    : "需要排查"
              }
              sublabel={node.panelUrl ? `Uptime ${formatUptime(xui?.uptimeSecs ?? 0)}` : "本机直测"}
              size={90}
              invertColor
            />
          </div>

          <div className="grid grid-cols-3 gap-2 border-t border-white/6 pt-2.5 text-center">
            <div>
              <div className="text-[10.5px] text-zinc-500">延迟</div>
              <div className="mt-0.5 font-mono-num text-[13px] font-semibold text-zinc-100">
                {snapshot?.rttMs != null ? `${Math.round(snapshot.rttMs)}ms` : "--"}
              </div>
            </div>
            <div>
              <div className="text-[10.5px] text-zinc-500">抖动</div>
              <div className="mt-0.5 font-mono-num text-[13px] font-semibold text-zinc-100">
                ±{snapshot?.jitterMs ?? 0}ms
              </div>
            </div>
            <div>
              <div className="text-[10.5px] text-zinc-500">丢包</div>
              <div
                className={`mt-0.5 font-mono-num text-[13px] font-semibold ${
                  (snapshot?.packetLossPct ?? 0) > 0 ? "text-amber-300" : "text-emerald-300"
                }`}
              >
                {snapshot?.packetLossPct ?? 0}%
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Row 2: VPS Hardware Rings + Quota Forecast */}
      <div className="grid grid-cols-12 gap-3.5">
        <div className="glass-card glass-card-hover col-span-7 rounded-2xl p-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-[12px] font-medium text-zinc-200">
              <Cpu className="h-3.5 w-3.5 text-sky-400" />
              硬件状态
            </div>
            <span className="font-mono-num text-[11px] text-zinc-500">
              Load {xui ? xui.loads.map((v) => v.toFixed(2)).join(" / ") : "--"}
            </span>
          </div>

          <div className="grid grid-cols-4 gap-2">
            <GaugeRing value={xui?.cpuPercent ?? 0} label="CPU" size={70} />
            <GaugeRing
              value={memPct}
              label="内存"
              sublabel={xui ? `${formatBytes(xui.memUsed)} / ${formatBytes(xui.memTotal)}` : "--"}
              size={70}
            />
            <GaugeRing
              value={swapPct}
              label="Swap"
              sublabel={xui && xui.swapTotal > 0 ? formatBytes(xui.swapUsed) : "未启用"}
              size={70}
            />
            <GaugeRing
              value={diskPct}
              label="磁盘"
              sublabel={xui ? formatBytes(xui.diskUsed) : "--"}
              size={70}
            />
          </div>
        </div>

        <div className="glass-card glass-card-hover col-span-5 flex flex-col justify-between rounded-2xl p-4">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-[12px] font-medium text-zinc-200">月度流量</span>
                {quota.source !== "xui" && (
                  <span
                    title={
                      quota.source === "vnstat"
                        ? "3x-ui 入站无流量，已自动读取主机 vnstat 本月双向网卡流量（跨重启持久化）"
                        : "3x-ui 入站无流量，已自动回退为主机网卡开机至今双向累计流量（装 vnstat 可跨重启按月统计）"
                    }
                    className="shrink-0 whitespace-nowrap rounded-full border border-sky-400/20 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-300"
                  >
                    {quota.source === "vnstat" ? "整机月耗" : "网卡累计"}
                  </span>
                )}
              </div>
              <span className="shrink-0 whitespace-nowrap font-mono-num text-[11px] text-zinc-400">
                {quota.canForecast ? `剩余 ${daysUntilReset(quota.resetDay)} 天` : "开机至今"}
              </span>
            </div>

            <div className="mt-2 flex items-baseline justify-between font-mono-num">
              <span className="text-[20px] font-semibold text-zinc-100">
                {formatBytes(quota.usedBytes)}
              </span>
              <span className="text-[11.5px] text-zinc-400">/ {formatBytes(quota.totalBytes)}</span>
            </div>

            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/8">
              <div
                className={`h-full rounded-full transition-all duration-500 ${
                  quotaPct > 85
                    ? "bg-gradient-to-r from-amber-500 to-rose-500"
                    : "bg-gradient-to-r from-emerald-500 to-sky-400"
                }`}
                style={{ width: `${Math.max(2, quotaPct)}%` }}
              />
            </div>

            {forecast && <div className="mt-2 flex items-center justify-between text-[11px]">
              <span className="font-mono-num text-zinc-400">
                预计月耗 {formatBytes(forecast.projectedBytes)}
              </span>
              <span className={forecast.willExceed ? "font-medium text-amber-300" : "font-medium text-emerald-300"}>
                {forecast.willExceed ? "预计偏紧" : "配额充裕"}
              </span>
            </div>}
          </div>

          <div className="mt-2.5 flex gap-2 border-t border-white/6 pt-2.5">
            <button
              onClick={handleCopySub}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/6 py-1.5 text-[11.5px] font-medium text-zinc-100 transition hover:bg-white/12"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5 text-sky-400" />}
              {copied ? "已复制" : "复制订阅"}
            </button>
            {subUrl && (
              <button
                onClick={() => onShowQr(`${node.city} 订阅二维码`, subUrl)}
                className="flex items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/6 px-3 py-1.5 text-[11.5px] font-medium text-zinc-200 transition hover:bg-white/12"
              >
                <QrCode className="h-3.5 w-3.5 text-emerald-400" />
                扫码
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Row 3: Precision Status Instrument Strip */}
      <div className="glass-card glass-card-hover rounded-2xl px-4 py-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center">
            <div className="flex min-w-0 flex-[1.35] items-center gap-2.5 pr-3.5">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/8 bg-white/[0.04]">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              </span>
              <div className="min-w-0">
                <div className="text-[10px] font-medium leading-none text-zinc-500">传输协议</div>
                <div
                  title="VLESS · Reality · Vision"
                  className="mt-1 truncate font-mono-num text-[11.5px] font-semibold leading-tight text-zinc-100"
                >
                  VLESS · Reality · Vision
                </div>
              </div>
            </div>

            <div className="flex min-w-0 flex-[1.05] items-center gap-2.5 border-l border-white/8 px-3.5">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/8 bg-white/[0.04]">
                <Globe className="h-3.5 w-3.5 text-sky-400" />
              </span>
              <div className="min-w-0">
                <div className="text-[10px] font-medium leading-none text-zinc-500">伪装域名</div>
                <div
                  title={node.realityTarget || "TLS 1.3 SNI"}
                  className="mt-1 truncate font-mono-num text-[11.5px] font-semibold leading-tight text-zinc-100"
                >
                  {node.realityTarget || "TLS 1.3 SNI"}
                </div>
              </div>
            </div>

            <div className="flex min-w-0 flex-[1.1] items-center gap-2.5 border-l border-white/8 px-3.5">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/8 bg-white/[0.04]">
                <Wifi className="h-3.5 w-3.5 text-emerald-400" />
              </span>
              <div className="min-w-0">
                <div className="text-[10px] font-medium leading-none text-zinc-500">本机代理</div>
                <div
                  title={
                    snapshot?.localShield.mihomoConnected
                      ? `${snapshot.localShield.mode.toUpperCase()} · TUN ${snapshot.localShield.tunStack ?? "mixed"}`
                      : "未连接"
                  }
                  className="mt-1 truncate font-mono-num text-[11.5px] font-semibold leading-tight text-zinc-100"
                >
                  {snapshot?.localShield.mihomoConnected
                    ? `${snapshot.localShield.mode.toUpperCase()} · TUN ${snapshot.localShield.tunStack ?? "mixed"}`
                    : "未连接"}
                </div>
              </div>
            </div>

            {transport && (
              <div
                className="flex min-w-0 flex-[0.95] items-center gap-2.5 border-l border-white/8 pl-3.5"
                title={transport.hint}
              >
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/8 bg-white/[0.04]">
                  <KeyRound
                    className={`h-3.5 w-3.5 ${transport.secure ? "text-emerald-400" : "text-amber-400"}`}
                  />
                </span>
                <div className="min-w-0">
                  <div className="text-[10px] font-medium leading-none text-zinc-500">面板通道</div>
                  <div
                    className={`mt-1 truncate font-mono-num text-[11.5px] font-semibold leading-tight ${
                      transport.secure ? "text-zinc-100" : "text-amber-300"
                    }`}
                  >
                    {transport.label}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center border-l border-white/8 pl-3.5">
            <button
              onClick={onOpenIpCare}
              title={ipCareBadge.title}
              className={`group inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 py-1.5 font-mono-num text-[11.5px] font-semibold transition ${ipCareBadge.cls}`}
            >
              <Radar className="h-3.5 w-3.5 shrink-0" />
              <span>{ipCareBadge.label}</span>
              <ChevronRight className="h-3 w-3 shrink-0 opacity-65 transition-transform group-hover:translate-x-0.5" />
            </button>
          </div>
        </div>

        {xui?.error && (
          <div className="mt-2 flex items-center gap-1.5 border-t border-white/6 pt-2 text-[11px] text-amber-300">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span className="truncate" title={xui.error}>
              {xui.error}
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
