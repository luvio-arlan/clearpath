import React, { Suspense, lazy, useMemo, useState } from "react";
import { Activity, Check, Copy, Globe2, ShieldAlert, ShieldCheck, SlidersHorizontal, Terminal, Zap } from "lucide-react";
import { EngineToggleRow } from "../components/engine/EngineToggleRow";
import { LinePicker } from "../components/engine/LinePicker";
import { SubscriptionQuota } from "../components/engine/SubscriptionQuota";
import { SparklineChart } from "../components/SparklineChart";
import { SegmentedControl, Switch } from "../components/ui/Controls";
import { useElementHeight } from "../hooks/useElementHeight";
import { useEngine } from "../hooks/useEngine";
import { useTransientFlag } from "../hooks/useTransientFlag";
import { copyText } from "../lib/clipboard";
import { normalizeMode, terminalProxyCommand } from "../lib/engine";
import { formatSpeed, formatSpeedInline } from "../lib/format";
import { lineHeadline } from "../lib/lines";
import type { SubscriptionLive } from "../types/subscription";
import type { TelemetrySnapshot } from "../types/telemetry";

const ConnectionsPanel = lazy(() =>
  import("../components/engine/ConnectionsPanel").then((m) => ({ default: m.ConnectionsPanel }))
);

const RIGHT_VIEWS = [
  { id: "telemetry", label: "实时流量" },
  { id: "connections", label: "活跃连接" },
] as const;

const Tile: React.FC<{ label: string; value: React.ReactNode; detail: string }> = ({ label, value, detail }) => (
  <div className="glass-card min-w-0 rounded-2xl px-3.5 py-3">
    <div className="text-[11px] text-zinc-500">{label}</div>
    <div className="mt-1 flex h-5 items-center gap-1 font-mono-num text-[16px] font-semibold leading-none text-zinc-100">{value}</div>
    <div className="mt-1 truncate font-mono-num text-[11px] text-zinc-400">{detail}</div>
  </div>
);

interface LineOverviewTabProps {
  snapshot: TelemetrySnapshot;
  live: SubscriptionLive | null;
  os: string;
  isProbing: boolean;
  onProbe: () => void;
  onOpenProfiles?: () => void;
  onToast?: (msg: string) => void;
}

/** Standalone Clash proxy hub: engine controls (TUN + System Proxy + mode), multi-group picker, live telemetry & connections. */
export const LineOverviewTab: React.FC<LineOverviewTabProps> = ({
  snapshot,
  live,
  os,
  isProbing,
  onProbe,
  onOpenProfiles,
  onToast,
}) => {
  const [chartRef, chartHeight] = useElementHeight<HTMLDivElement>(150);
  const [rightView, setRightView] = useState<"telemetry" | "connections">("telemetry");
  const [copiedCmd, flashCopiedCmd] = useTransientFlag(1800);
  const engine = useEngine(onProbe);

  const head = live ? lineHeadline(live) : null;
  const shield = snapshot.localShield;
  const down = formatSpeed(shield.localDownBps);
  const up = formatSpeed(shield.localUpBps);
  const chart = useMemo(
    () => snapshot.history.map((pt) => ({ ts: pt.ts, primary: pt.localDownBps, secondary: pt.localUpBps })),
    [snapshot.history]
  );
  const isDirect = engine.status.phase === "running" && normalizeMode(engine.status.mode) === "direct";
  const shieldOk = !isDirect && shield.ipv6Leak === false && shield.tunEnabled === true;
  const shieldAlert =
    shield.ipv6Leak === true || (shield.ipv6Leak === false && shield.tunEnabled === false);

  const handleCopyTerminalCmd = async () => {
    const cmd = terminalProxyCommand(engine.status.mixedPort, os);
    if (await copyText(cmd)) {
      flashCopiedCmd();
      onToast?.("已复制终端代理环境变量命令");
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2">
        <EngineToggleRow engine={engine} verifying={isProbing && engine.status.phase === "running"} />

        <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span className="whitespace-nowrap text-[12px] font-medium text-zinc-200">TUN 虚拟网卡</span>
              <Switch
                checked={engine.status.tunEnabled}
                onChange={(on) => void engine.setTun(on)}
                label="TUN 虚拟网卡"
              />
            </div>
            <span aria-hidden className="h-4 w-px bg-hairline" />
            <div className="flex items-center gap-2">
              <Globe2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              <span className="whitespace-nowrap text-[12px] font-medium text-zinc-200">系统代理</span>
              <Switch
                checked={engine.status.systemProxy}
                onChange={(on) => void engine.setSystemProxy(on)}
                label="系统代理"
              />
            </div>
            <span aria-hidden className="hidden h-4 w-px bg-hairline sm:inline-block" />
            <span className="shrink-0 whitespace-nowrap rounded-full border border-hairline bg-fill px-2.5 py-0.5 font-mono-num text-[11px] text-zinc-300">
              混合端口 :{engine.status.mixedPort} · {engine.status.composeMode === "managed" ? "托管模式" : "合并模式"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopyTerminalCmd()}
              title="复制终端代理环境变量命令（HTTP / SOCKS5）"
              className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[11.5px] font-medium text-zinc-200"
            >
              {copiedCmd ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Terminal className="h-3.5 w-3.5 text-sky-300" />
              )}
              {copiedCmd ? "已复制命令" : "终端代理"}
              {!copiedCmd && <Copy className="h-3 w-3 text-zinc-500" />}
            </button>
            {onOpenProfiles && (
              <button
                type="button"
                onClick={onOpenProfiles}
                className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[11.5px] font-medium text-zinc-200"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 text-emerald-400" />
                管理订阅
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.12fr)]">
        <section className="glass-card relative h-[460px] rounded-2xl md:min-h-[460px] md:h-auto">
          <div className="absolute inset-3">
            <LinePicker />
          </div>
        </section>

        <div className="flex min-w-0 flex-col gap-3">
          <section className="glass-card flex h-[300px] flex-col rounded-2xl px-4 pb-3 pt-3">
            <div className="mb-2 flex shrink-0 items-center justify-between gap-2">
              <SegmentedControl
                label="视图切换"
                size="sm"
                value={rightView}
                options={RIGHT_VIEWS}
                onChange={setRightView}
              />
              {rightView === "telemetry" && (
                <button
                  type="button"
                  onClick={onProbe}
                  disabled={isProbing || !shield.mihomoConnected}
                  title="AI 连通性与防泄露端到端验真"
                  className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[11.5px] font-medium text-zinc-200 disabled:opacity-50"
                >
                  {isProbing ? (
                    <Activity className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                  ) : (
                    <Zap className="h-3.5 w-3.5 text-emerald-400" />
                  )}
                  验真测速
                </button>
              )}
            </div>

            {rightView === "telemetry" ? (
              <>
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
                  <span className="ml-auto truncate font-sans text-[11.5px] text-zinc-500">
                    {head ? head.subtitle : "本机实时流量"}
                  </span>
                </div>
                <div ref={chartRef} className="mt-2 min-h-0 flex-1">
                  <SparklineChart data={chart} height={chartHeight} compact formatValue={formatSpeedInline} />
                </div>
              </>
            ) : (
              <div className="min-h-0 flex-1">
                <Suspense fallback={<div className="py-8 text-center text-[12px] text-zinc-500">加载连接面板...</div>}>
                  <ConnectionsPanel />
                </Suspense>
              </div>
            )}
          </section>

          <div className="grid grid-cols-3 gap-2">
            <Tile
              label="延迟 / 抖动"
              value={isDirect ? "直连" : snapshot.rttMs != null ? `${Math.round(snapshot.rttMs)}ms` : "--"}
              detail={
                isDirect
                  ? "未经过代理线路"
                  : shield.mihomoConnected
                    ? `±${snapshot.jitterMs}ms · 丢包 ${snapshot.packetLossPct}%`
                    : "未接管"
              }
            />
            <Tile
              label="连接"
              value={`${shield.activeConnections}`}
              detail={`代理 ${shield.proxyConnections} · 直连 ${shield.directConnections}`}
            />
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
                  <span className="font-sans text-[14px] text-zinc-300">待机</span>
                )
              }
              detail={
                isDirect
                  ? "全部流量直接出站"
                  : shield.mihomoConnected
                    ? shield.tunEnabled
                      ? `TUN · ${shield.tunStack ?? "mixed"}`
                      : `系统代理 :${engine.status.mixedPort}`
                    : "内核未连接"
              }
            />
          </div>

          {live && <SubscriptionQuota live={live} shield={shield} />}
        </div>
      </div>
    </div>
  );
};
