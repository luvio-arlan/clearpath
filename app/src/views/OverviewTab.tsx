import React, { useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, Check, ChevronRight, Copy, QrCode } from "lucide-react";
import type {
  IpCareReport,
  NodeConfig,
  TelemetrySnapshot,
} from "../types/telemetry";
import { TrafficChart } from "../components/charts/TrafficChart";
import { SegmentedControl } from "../components/ui/Controls";
import {
  daysUntilReset,
  forecastCycleUsage,
  formatBytes,
  formatSpeed,
  formatUptime,
} from "../lib/format";
import { useTransientFlag } from "../hooks/useTransientFlag";
import { useElementHeight } from "../hooks/useElementHeight";
import { useThroughput } from "../hooks/useLiveTraffic";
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

type Tone = "good" | "warn" | "bad" | "idle";

const TONE_TEXT: Record<Tone, string> = {
  good: "text-emerald-400",
  warn: "text-amber-400",
  bad: "text-rose-400",
  idle: "text-zinc-400",
};

function ipCareSummary(report?: IpCareReport | null): { value: string; caption: string; tone: Tone; title: string } {
  const score = report ? ipCareScore(report) : null;
  if (!report || score === null) {
    return { value: "--", caption: report ? "评分不可用" : "尚未体检", tone: "idle", title: "前往 IP 养护执行纯净度体检" };
  }
  if (report.googleRadar.status === "cn_locked") {
    return { value: String(score), caption: "地区判定异常", tone: "bad", title: "Google/YouTube 地区判定为 CN，点击前往纠偏" };
  }
  if (report.riskLevel === "high" || report.dnsblListed > 0) {
    return { value: String(score), caption: `黑名单 ${report.dnsblListed} 项`, tone: "bad", title: "IP 高危，点击查看详情" };
  }
  if (report.riskLevel === "watch" || report.googleRadar.status === "drifted") {
    return { value: String(score), caption: "存在波动项", tone: "warn", title: "IP 存在波动项，点击查看详情" };
  }
  const region = report.countryCode ? `${report.countryCode} · ` : "";
  return { value: String(score), caption: `${region}${report.isDualIsp ? "原生双 ISP" : "纯净"}`, tone: "good", title: report.asn ?? "IP 纯净" };
}

const Metric: React.FC<{
  title: string;
  value: React.ReactNode;
  unit?: string;
  caption: React.ReactNode;
  tone?: Tone;
  children?: React.ReactNode;
}> = ({ title, value, unit, caption, tone = "idle", children }) => (
  <div className="@container min-w-0">
    <div className="truncate text-[12px] font-medium text-zinc-400">{title}</div>
    <div className="mt-1.5 flex min-w-0 items-baseline gap-1 whitespace-nowrap font-mono-num">
      <span className="text-[28px] font-semibold leading-none tracking-[-0.02em] text-zinc-100 @max-[140px]:text-[24px]">{value}</span>
      {unit && <span className="truncate text-[13px] font-medium text-zinc-400 @max-[140px]:text-[12px]">{unit}</span>}
    </div>
    {children}
    <div className={`mt-1.5 truncate text-[12px] font-medium ${TONE_TEXT[tone]}`}>{caption}</div>
  </div>
);

const Meter: React.FC<{ label: string; pct: number; sub: string }> = ({ label, pct, sub }) => {
  const tone = pct >= 90 ? "bg-rose-500" : pct >= 75 ? "bg-amber-500" : "bg-emerald-500";
  const [used, total] = sub.split(" / ");
  return (
    <div className="@container min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[12px] text-zinc-400">{label}</span>
        <span className="font-mono-num text-[15px] font-semibold text-zinc-100">
          {Math.round(pct)}
          <span className="text-[11px] font-medium text-zinc-500">%</span>
        </span>
      </div>
      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-track">
        <div className={`h-full rounded-full transition-all duration-500 ${tone}`} style={{ width: `${Math.max(1, Math.min(100, pct))}%` }} />
      </div>
      <div className="mt-1 truncate font-mono-num text-[11px] text-zinc-500" title={sub}>
        {used}
        {total && <span className="@max-[104px]:hidden"> / {total}</span>}
      </div>
    </div>
  );
};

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
  const [chartRef, chartHeight] = useElementHeight<HTMLDivElement>(200);

  const isLocal = source === "local";
  const localOnline = Boolean(snapshot?.localShield.mihomoConnected);
  const vpsPanelOffline =
    !isLocal &&
    Boolean(snapshot?.xui.panelTransport && snapshot.xui.panelTransport !== "none") &&
    !snapshot?.xui.connected;
  const throughput = useThroughput(isLocal ? undefined : snapshot?.history, isLocal && localOnline);
  const downBps = throughput.tip ? throughput.tip.down : isLocal
    ? (localOnline ? snapshot?.localShield.localDownBps ?? 0 : 0)
    : snapshot?.xui.netDownBps ?? 0;
  const upBps = throughput.tip ? throughput.tip.up : isLocal
    ? (localOnline ? snapshot?.localShield.localUpBps ?? 0 : 0)
    : snapshot?.xui.netUpBps ?? 0;

  const downFmt = isLocal && !localOnline
    ? { value: "未开启", unit: "" }
    : vpsPanelOffline
      ? { value: "离线", unit: "" }
      : formatSpeed(downBps);
  const upFmt = (isLocal && !localOnline) || vpsPanelOffline ? { value: "--", unit: "" } : formatSpeed(upBps);


  const xui = snapshot?.xui;
  const memPct = xui && xui.memTotal > 0 ? (xui.memUsed / xui.memTotal) * 100 : 0;
  const swapPct = xui && xui.swapTotal > 0 ? (xui.swapUsed / xui.swapTotal) * 100 : 0;
  const diskPct = xui && xui.diskTotal > 0 ? (xui.diskUsed / xui.diskTotal) * 100 : 0;

  const quota = summarizeQuota(node, snapshot?.clients ?? [], xui);
  const forecast = quota.canForecast ? forecastCycleUsage(quota.usedBytes, quota.totalBytes, quota.resetDay) : null;
  const quotaPct = quota.totalBytes > 0 ? Math.min(100, 100 * quota.usedBytes / quota.totalBytes) : 0;
  const transport = describePanelTransport(xui?.panelTransport);
  const ipCare = ipCareSummary(ipCareReport);
  const health = snapshot?.healthScore ?? 0;
  const loss = snapshot?.packetLossPct ?? 0;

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
    <div className="flex h-full min-h-[500px] flex-col gap-3.5">
      <div className="grid shrink-0 grid-cols-4 gap-3.5">
        <div className="glass-card rounded-2xl px-4 py-3.5">
          <Metric
            title="节点健康"
            value={snapshot ? health : "--"}
            caption={health >= 85 ? "健康稳定" : health >= 60 ? "轻微波动" : "需要排查"}
            tone={!snapshot ? "idle" : health >= 85 ? "good" : health >= 60 ? "warn" : "bad"}
          />
        </div>
        <div className="glass-card rounded-2xl px-4 py-3.5">
          <Metric
            title="延迟"
            value={snapshot?.rttMs != null ? Math.round(snapshot.rttMs) : "--"}
            unit="ms"
            caption={
              <span className="font-mono-num">
                ±{snapshot?.jitterMs ?? 0}ms · 丢包 {loss}%
              </span>
            }
            tone={loss > 0 ? "warn" : "idle"}
          />
        </div>
        <button
          type="button"
          onClick={onOpenIpCare}
          title={ipCare.title}
          className="glass-card glass-card-hover group relative flex cursor-pointer flex-col rounded-2xl px-4 py-3.5 text-left"
        >
          <ChevronRight className="absolute right-3 top-3.5 h-4 w-4 text-zinc-500 transition-transform group-hover:translate-x-0.5" />
          <Metric title="IP 纯净度" value={ipCare.value} caption={ipCare.caption} tone={ipCare.tone} />
        </button>
        <div className="glass-card rounded-2xl px-4 py-3.5">
          <Metric
            title={quota.source === "vnstat" ? "本月流量 · 整机" : quota.source === "xui" ? "本月流量" : "网卡累计流量"}
            value={formatBytes(quota.usedBytes).split(" ")[0]}
            unit={`${formatBytes(quota.usedBytes).split(" ")[1] ?? ""} / ${formatBytes(quota.totalBytes)}`}
            caption={
              forecast ? (
                <>
                  <span className="@max-[150px]:hidden">剩余 {daysUntilReset(quota.resetDay)} 天 · </span>
                  预计 {formatBytes(forecast.projectedBytes)}
                </>
              ) : (
                "开机至今"
              )
            }
            tone={forecast?.willExceed || quotaPct > 85 ? "warn" : "idle"}
          >
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-track">
              <div
                className={`h-full rounded-full transition-all duration-500 ${quotaPct > 85 ? "bg-amber-500" : "bg-emerald-500"}`}
                style={{ width: `${Math.max(2, quotaPct)}%` }}
              />
            </div>
          </Metric>
        </div>
      </div>

      <div className="glass-card flex min-h-[200px] flex-1 flex-col rounded-2xl px-4 pb-3 pt-3.5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-[12px] font-medium text-zinc-400">实时吞吐</div>
            <div className="mt-1.5 flex items-baseline gap-5 font-mono-num">
              <span className="flex items-baseline gap-1">
                <ArrowDown className="h-4 w-4 self-center text-emerald-400" />
                <span className="text-[28px] font-semibold leading-none tracking-[-0.02em] text-zinc-100">{downFmt.value}</span>
                <span className="text-[13px] font-medium text-zinc-400">{downFmt.unit}</span>
              </span>
              <span className="flex items-baseline gap-1">
                <ArrowUp className="h-3.5 w-3.5 self-center text-sky-400" />
                <span className="text-[19px] font-semibold leading-none text-zinc-200">{upFmt.value}</span>
                <span className="text-[12px] text-zinc-500">{upFmt.unit}</span>
              </span>
            </div>
          </div>
          <SegmentedControl
            label="吞吐来源"
            size="sm"
            value={source}
            options={[
              { id: "local", label: "本机" },
              { id: "vps", label: "VPS" },
            ]}
            onChange={setSource}
          />
        </div>

        <div ref={chartRef} className="relative mt-2 min-h-0 flex-1">
          <div className="absolute inset-0">
            <TrafficChart data={throughput.data} spanMs={throughput.spanMs} grow={throughput.grow} height={Math.max(96, chartHeight)} />
          </div>
        </div>

        <div className="mt-2 flex items-center justify-between gap-4 font-mono-num text-[11.5px] text-zinc-500">
          <span>
            ↑ {formatBytes(isLocal ? snapshot?.localShield.localUpTotal ?? 0 : xui?.netSentTotal ?? 0)}
            <span className="mx-2 text-zinc-600">·</span>↓{" "}
            {formatBytes(isLocal ? snapshot?.localShield.localDownTotal ?? 0 : xui?.netRecvTotal ?? 0)}
          </span>
          <span>
            {isLocal
              ? localOnline
                ? `代理 ${snapshot?.localShield.proxyConnections ?? 0} · 直连 ${snapshot?.localShield.directConnections ?? 0}`
                : "本机代理未开启"
              : `TCP ${xui?.tcpCount ?? 0} · UDP ${xui?.udpCount ?? 0}`}
          </span>
        </div>
      </div>

      <div className="grid shrink-0 grid-cols-12 gap-3.5">
        <div className="glass-card col-span-8 rounded-2xl px-4 py-3.5">
          <div className="mb-3 flex items-center justify-between gap-3">
            <span className="text-[12px] font-medium text-zinc-400">服务器</span>
            <span className="truncate font-mono-num text-[11.5px] text-zinc-500">
              {xui
                ? `运行 ${formatUptime(xui.uptimeSecs)} · 负载 ${xui.loads.map((v) => v.toFixed(2)).join(" ")}`
                : "未接入面板"}
            </span>
          </div>
          <div className="grid grid-cols-4 gap-4 min-[1100px]:gap-5">
            <Meter label="CPU" pct={xui?.cpuPercent ?? 0} sub={xui?.xrayVersion ? `Xray ${xui.xrayVersion}` : "--"} />
            <Meter label="内存" pct={memPct} sub={xui ? `${formatBytes(xui.memUsed)} / ${formatBytes(xui.memTotal)}` : "--"} />
            <Meter label="Swap" pct={swapPct} sub={xui && xui.swapTotal > 0 ? formatBytes(xui.swapUsed) : "未启用"} />
            <Meter label="磁盘" pct={diskPct} sub={xui ? `${formatBytes(xui.diskUsed)} / ${formatBytes(xui.diskTotal)}` : "--"} />
          </div>
        </div>

        <div className="glass-card col-span-4 flex flex-col justify-between rounded-2xl px-4 py-3.5">
          <div>
            <div className="text-[12px] font-medium text-zinc-400">订阅</div>
            <div className="mt-1 truncate text-[12px] text-zinc-500" title={subUrl || undefined}>
              {subUrl ? "通用订阅链接，可导入任意客户端" : "当前节点未配置订阅链接"}
            </div>
          </div>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={handleCopySub}
              title="复制通用订阅链接至剪贴板"
              className="lg-cta inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-full text-[12.5px] font-medium"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? "已复制" : "复制订阅"}
            </button>
            {subUrl && (
              <button
                type="button"
                onClick={() => onShowQr(`${node.city} 订阅二维码`, subUrl)}
                title="显示移动端扫码导入二维码"
                aria-label="显示订阅二维码"
                className="lg-glass-pill inline-flex h-8 w-8 items-center justify-center rounded-full text-zinc-200"
              >
                <QrCode className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>

      {(xui?.error || (transport && !transport.secure)) && (
        <div className="flex shrink-0 items-center gap-2 rounded-xl bg-amber-500/12 px-3.5 py-2 text-[12px] text-amber-400">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate" title={xui?.error || transport?.hint}>
            {xui?.error || `面板通道：${transport?.label}`}
          </span>
        </div>
      )}
    </div>
  );
};
