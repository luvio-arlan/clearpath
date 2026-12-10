import React, { Suspense, lazy, useMemo, useState } from "react";
import { Activity, Check, ChevronRight, Copy, LayoutDashboard, Route, ShieldAlert, ShieldCheck, Zap } from "lucide-react";
import { LATENCY_DOT, latencyGrade } from "../lib/latency";
import { RegionMark } from "../components/ui/RegionMark";
import { EngineToggleRow } from "../components/engine/EngineToggleRow";
import { SparklineChart } from "../components/SparklineChart";
import { StatusBadge } from "../components/StatusBadge";
import { SegmentedControl } from "../components/ui/Controls";
import { useElementHeight } from "../hooks/useElementHeight";
import { useEngine } from "../hooks/useEngine";
import { useTransientFlag } from "../hooks/useTransientFlag";
import { copyText } from "../lib/clipboard";
import { daysUntilReset, formatBytes, formatSpeed, formatSpeedInline } from "../lib/format";
import { lineHeadline } from "../lib/lines";
import { summarizeQuota } from "../lib/quota";
import { api } from "../lib/tauri";
import type { NodeConfig, TelemetrySnapshot } from "../types/telemetry";

const LinePicker = lazy(() => import("../components/engine/LinePicker").then((m) => ({ default: m.LinePicker })));
const SubscriptionQuota = lazy(() =>
  import("../components/engine/SubscriptionQuota").then((m) => ({ default: m.SubscriptionQuota }))
);

type Channel = "local" | "vps";

const CHANNEL_OPTIONS = [
  { id: "local", label: "本机" },
  { id: "vps", label: "VPS" },
] as const;

interface HudPanelProps {
  activeNode: NodeConfig;
  isDemo: boolean;
  snapshot: TelemetrySnapshot | null;
  isProbing: boolean;
  onProbe: () => void;
}

const Tile: React.FC<{ label: string; value: React.ReactNode; detail: string }> = ({ label, value, detail }) => (
  <div className="glass-card min-w-0 rounded-2xl px-3 py-2.5">
    <div className="text-[11px] text-zinc-500">{label}</div>
    <div className="mt-1 flex h-5 items-center gap-1 font-mono-num text-[15px] font-semibold leading-none text-zinc-100">
      {value}
    </div>
    <div className="mt-1 truncate font-mono-num text-[11px] text-zinc-400">{detail}</div>
  </div>
);

const ActionButton: React.FC<{
  onClick: () => void;
  title: string;
  icon: React.ReactNode;
  label: string;
  primary?: boolean;
  disabled?: boolean;
}> = ({ onClick, title, icon, label, primary, disabled }) => (
  <button
    type="button"
    onClick={onClick}
    title={title}
    disabled={disabled}
    className={`flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl text-[12px] font-medium transition disabled:opacity-50 ${
      primary
        ? "border border-emerald-400/30 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30"
        : "lg-glass-pill text-zinc-200"
    }`}
  >
    {icon}
    {label}
  </button>
);

export const HudPanel: React.FC<HudPanelProps> = ({ activeNode, isDemo, snapshot, isProbing, onProbe }) => {
  const [channel, setChannel] = useState<Channel>("local");
  const [copied, flashCopied] = useTransientFlag(1800, activeNode.id);
  const [chartRef, chartHeight] = useElementHeight<HTMLDivElement>(120);
  const engine = useEngine(onProbe);
  const [picker, setPicker] = useState<"open" | "closing" | null>(null);
  const closePicker = () => {
    setPicker("closing");
    window.setTimeout(() => setPicker(null), 170);
  };

  const xui = snapshot?.xui;
  const shield = snapshot?.localShield;
  const live = snapshot?.subscription ?? null;
  const hostless = activeNode.id === "__demo__" && Boolean(live);
  const canPickLine = Boolean(live || shield?.mihomoConnected);
  const head = hostless && live ? lineHeadline(live) : null;
  const isDirect = Boolean(shield?.mihomoConnected && shield.mode === "direct");
  const useLocal = hostless || (channel === "local" && Boolean(shield?.mihomoConnected));
  const vpsOffline = !useLocal && Boolean(xui?.panelTransport && xui.panelTransport !== "none") && !xui?.connected;
  const down = vpsOffline
    ? { value: "离线", unit: "" }
    : formatSpeed((useLocal ? shield?.localDownBps : xui?.netDownBps) ?? 0);
  const up = vpsOffline
    ? { value: "--", unit: "" }
    : formatSpeed((useLocal ? shield?.localUpBps : xui?.netUpBps) ?? 0);

  const chartData = useMemo(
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

  const clients = snapshot?.clients ?? [];
  const quota = summarizeQuota(activeNode, clients, xui);
  const quotaPct = quota.totalBytes > 0 ? Math.min(100, (quota.usedBytes / quota.totalBytes) * 100) : 0;
  const quotaLabel =
    quota.source === "vnstat"
      ? "整机月流量"
      : quota.source === "nic"
        ? "网卡累计流量"
        : quota.ownerLabel
          ? `配额 · ${quota.ownerLabel}`
          : "月度流量配额";
  const quotaHint =
    quota.source === "vnstat"
      ? "3x-ui 入站无流量，已读取主机 vnstat 本月双向网卡流量"
      : quota.source === "nic"
        ? "3x-ui 入站无流量，已回退为主机网卡开机至今双向累计流量"
        : undefined;

  const memPct = xui && xui.memTotal > 0 ? Math.round((xui.memUsed / xui.memTotal) * 100) : 0;
  const shieldOk = !isDirect && shield?.ipv6Leak === false && shield.tunEnabled === true;
  const shieldAlert = shield?.ipv6Leak === true || (shield?.ipv6Leak === false && shield.tunEnabled === false);
  const score = snapshot?.healthScore ?? (isDemo ? 98 : "--");
  const badge = isDirect
    ? { status: "degraded", label: "直连模式" }
    : hostless && live
      ? live.mihomoConnected
        ? { status: snapshot?.healthStatus ?? "degraded", label: `${score}分` }
        : { status: "idle", label: "未开启" }
      : { status: snapshot?.healthStatus ?? "demo", label: isDemo ? `演示 · ${score}分` : `${score}分` };

  const handleCopySub = async () => {
    const url = clients[0]?.subUrl || activeNode.subUrl;
    if (url && (await copyText(url))) flashCopied();
  };

  return (
    <div data-picker={picker === "open"} className="hud-stack relative flex h-full flex-col gap-2.5">
      <header className="flex items-center gap-2.5 px-1 pt-0.5">
        {head ? (
          <button
            type="button"
            onClick={() => setPicker("open")}
            title="切换线路"
            className="group -m-1 flex min-w-0 flex-1 items-center gap-2.5 rounded-xl p-1 text-left transition-colors hover:bg-[var(--capsule-hover)]"
          >
            <RegionMark cc={head.cc} size="md" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-semibold tracking-tight text-zinc-100">{head.title}</span>
              <span className="block truncate text-[11.5px] text-zinc-500">{head.subtitle}</span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500 transition-transform group-hover:translate-x-0.5" />
          </button>
        ) : (
          <>
            <RegionMark flag={activeNode.flag} size="md" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-semibold tracking-tight text-zinc-100">
                {activeNode.city} · {activeNode.ispTag}
              </div>
              <div className="truncate font-mono-num text-[11.5px] text-zinc-500">
                {activeNode.host}:{activeNode.vlessPort}
              </div>
            </div>
          </>
        )}
        <StatusBadge status={badge.status} label={badge.label} />
      </header>

      <EngineToggleRow engine={engine} verifying={isProbing && engine.status.phase === "running"} />

      <section className="glass-card flex min-h-0 flex-1 flex-col rounded-2xl px-3.5 pb-2 pt-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-baseline gap-3 font-mono-num">
            <span className="flex items-baseline gap-1">
              <span className="text-[12px] text-emerald-400">↓</span>
              <span className="text-[24px] font-semibold leading-none tracking-tight text-zinc-50">{down.value}</span>
              <span className="text-[11px] text-zinc-400">{down.unit}</span>
            </span>
            <span className="flex items-baseline gap-1">
              <span className="text-[11px] text-sky-400">↑</span>
              <span className="text-[15px] font-medium text-zinc-200">{up.value}</span>
              <span className="text-[11px] text-zinc-500">{up.unit}</span>
            </span>
          </div>
          {!hostless && (
            <SegmentedControl label="流量来源" size="sm" value={channel} options={CHANNEL_OPTIONS} onChange={setChannel} />
          )}
        </div>
        <div ref={chartRef} className="mt-2 min-h-0 flex-1">
          <SparklineChart data={chartData} height={chartHeight} compact formatValue={formatSpeedInline} />
        </div>
      </section>

      <div className="grid grid-cols-3 gap-2">
        <Tile
          label="延迟 / 抖动"
          value={
            snapshot?.rttMs != null ? (
              <>
                <span className={`mr-0.5 h-1.5 w-1.5 shrink-0 rounded-full ${LATENCY_DOT[latencyGrade(snapshot.rttMs)]}`} />
                {Math.round(snapshot.rttMs)}ms
              </>
            ) : hostless && live && !live.mihomoConnected ? (
              "--"
            ) : (
              "离线"
            )
          }
          detail={hostless && live && !live.mihomoConnected ? "未开启" : `±${snapshot?.jitterMs ?? 0}ms · 丢包 ${snapshot?.packetLossPct ?? 0}%`}
        />
        {hostless ? (
          <Tile
            label="连接"
            value={`${shield?.activeConnections ?? 0}`}
            detail={`代理 ${shield?.proxyConnections ?? 0} · 直连 ${shield?.directConnections ?? 0}`}
          />
        ) : (
          <Tile
            label="VPS 负载"
            value={`CPU ${Math.round(xui?.cpuPercent ?? 0)}%`}
            detail={`内存 ${memPct}% · ${xui?.tcpCount ?? 0} 连接`}
          />
        )}
        <Tile
          label="防泄露盾"
          value={
            isDirect ? (
              <>
                <ShieldAlert className="h-4 w-4 text-amber-400" />
                <span className="font-sans text-[14px] text-amber-300">直连中</span>
              </>
            ) : shieldOk ? (
              <>
                <ShieldCheck className="h-4 w-4 text-emerald-400" />
                <span className="font-sans text-[14px] text-emerald-300">安全</span>
              </>
            ) : shieldAlert ? (
              <>
                <ShieldAlert className="h-4 w-4 text-rose-400" />
                <span className="font-sans text-[14px] text-rose-300">告警</span>
              </>
            ) : (
              <span className="font-sans text-[14px] text-zinc-300">{snapshot ? "未检测" : "待机"}</span>
            )
          }
          detail={
            isDirect
              ? "未经过代理线路"
              : shield?.mihomoConnected
                ? shield.tunEnabled
                  ? `TUN · ${shield.tunStack ?? "mixed"}`
                  : "系统代理"
                : "Mihomo 未连接"
          }
        />
      </div>

      {hostless && live ? (
        <Suspense fallback={null}>
          <SubscriptionQuota live={live} shield={shield} />
        </Suspense>
      ) : (
      <section className="glass-card rounded-2xl px-3.5 py-3">
        <div className="flex items-baseline justify-between gap-2 text-[12px]">
          <span className="truncate font-medium text-zinc-200" title={quotaHint}>
            {quotaLabel}
          </span>
          <span className="shrink-0 font-mono-num text-zinc-400">
            {formatBytes(quota.usedBytes)} / {formatBytes(quota.totalBytes)}
          </span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-track">
          <div
            className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-sky-400 transition-all duration-500"
            style={{ width: `${Math.max(2, quotaPct)}%` }}
          />
        </div>
        <div className="mt-1.5 flex justify-between gap-2 font-mono-num text-[11px] text-zinc-500">
          <span>
            {quota.canForecast
              ? `已用 ${quotaPct.toFixed(1)}% · ${daysUntilReset(quota.resetDay)} 天后重置`
              : `开机累计 · ${quotaPct.toFixed(1)}%`}
          </span>
          {clients.length > 1 && <span className="font-sans">{clients.length} 位成员</span>}
        </div>
      </section>
      )}

      <div className="grid grid-cols-3 gap-2">
        <ActionButton
          onClick={onProbe}
          disabled={isProbing}
          title="立即执行 AI 连通性与防泄露端到端验真"
          icon={
            isProbing ? (
              <Activity className="h-3.5 w-3.5 animate-spin text-emerald-400" />
            ) : (
              <Zap className="h-3.5 w-3.5 text-emerald-400" />
            )
          }
          label="验真测速"
        />
        {canPickLine ? (
          <ActionButton
            onClick={() => setPicker("open")}
            title="查看全部策略组与线路、测速并切换"
            icon={<Route className="h-3.5 w-3.5 text-sky-400" />}
            label="切换线路"
          />
        ) : (
          <ActionButton
            onClick={handleCopySub}
            title="复制当前节点通用订阅链接"
            icon={copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5 text-sky-400" />}
            label={copied ? "已复制" : "复制订阅"}
          />
        )}
        <ActionButton
          primary
          onClick={() => api.openMainWindow().catch(() => {})}
          title="打开完整 Clearpath 驾驶舱"
          icon={<LayoutDashboard className="h-3.5 w-3.5" />}
          label="完整看板"
        />
      </div>

      {picker && (
        <Suspense fallback={null}>
          <LinePicker closing={picker === "closing"} onRequestClose={closePicker} />
        </Suspense>
      )}
    </div>
  );
};
