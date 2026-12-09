import React, { useMemo, useState } from "react";
import { RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { EngineToggleRow } from "../components/engine/EngineToggleRow";
import { ExitProfilePanel } from "../components/engine/ExitProfilePanel";
import { LinePicker } from "../components/engine/LinePicker";
import { SubscriptionQuota } from "../components/engine/SubscriptionQuota";
import { SparklineChart } from "../components/SparklineChart";
import { SegmentedControl } from "../components/ui/Controls";
import { useElementHeight } from "../hooks/useElementHeight";
import { useEngine } from "../hooks/useEngine";
import { useExitProfile } from "../hooks/useExitProfile";
import { normalizeMode } from "../lib/engine";
import { describeShieldTile } from "../lib/exitProfile";
import { formatBytes, formatSpeed, formatSpeedInline } from "../lib/format";
import { lineHeadline } from "../lib/lines";
import type { SubscriptionLive } from "../types/subscription";
import type { TelemetrySnapshot } from "../types/telemetry";

const RIGHT_VIEWS = [
  { id: "exit", label: "出口画像" },
  { id: "telemetry", label: "实时流量" },
] as const;

const SHIELD_TEXT: Record<string, string> = {
  emerald: "text-emerald-300",
  sky: "text-sky-300",
  amber: "text-amber-300",
  rose: "text-rose-300",
  zinc: "text-zinc-300",
};

const Tile: React.FC<{
  label: string;
  value: React.ReactNode;
  detail: string;
  onClick?: () => void;
  title?: string;
}> = ({ label, value, detail, onClick, title }) => {
  const cls =
    "glass-card min-w-0 rounded-2xl px-3.5 py-3 text-left" +
    (onClick ? " glass-card-hover cursor-pointer" : "");
  if (onClick) {
    return (
      <button type="button" onClick={onClick} title={title} className={cls}>
        <div className="text-[11px] text-zinc-500">{label}</div>
        <div className="mt-1 flex h-5 items-center gap-1 font-mono-num text-[15.5px] font-semibold leading-none text-zinc-100">
          {value}
        </div>
        <div className="mt-1 truncate font-mono-num text-[11px] text-zinc-400">{detail}</div>
      </button>
    );
  }
  return (
    <div title={title} className={cls}>
      <div className="text-[11px] text-zinc-500">{label}</div>
      <div className="mt-1 flex h-5 items-center gap-1 font-mono-num text-[15.5px] font-semibold leading-none text-zinc-100">
        {value}
      </div>
      <div className="mt-1 truncate font-mono-num text-[11px] text-zinc-400">{detail}</div>
    </div>
  );
};

interface LineOverviewTabProps {
  snapshot: TelemetrySnapshot;
  live: SubscriptionLive | null;
  isProbing: boolean;
  onProbe: () => void;
}

export const LineOverviewTab: React.FC<LineOverviewTabProps> = ({
  snapshot,
  live,
  isProbing,
  onProbe,
}) => {
  const [chartRef, chartHeight] = useElementHeight<HTMLDivElement>(188);
  const [rightView, setRightView] = useState<"exit" | "telemetry">("exit");
  const engine = useEngine(onProbe);

  const triggerKey = `${engine.status.phase}|${normalizeMode(engine.status.mode)}|${live?.proxyName ?? ""}`;
  const exitProfile = useExitProfile(triggerKey);

  const head = live ? lineHeadline(live) : null;
  const shield = snapshot.localShield;
  const down = formatSpeed(shield.localDownBps);
  const up = formatSpeed(shield.localUpBps);
  const chart = useMemo(
    () => snapshot.history.map((pt) => ({ ts: pt.ts, primary: pt.localDownBps, secondary: pt.localUpBps })),
    [snapshot.history]
  );
  const isDirect = engine.status.phase === "running" && normalizeMode(engine.status.mode) === "direct";
  const effectiveIpv6Leak = exitProfile.profile?.ipv6Leak ?? shield.ipv6Leak;
  const shieldView = describeShieldTile({
    connected: shield.mihomoConnected,
    isDirect,
    tunEnabled: shield.tunEnabled,
    tunStack: shield.tunStack,
    systemProxy: engine.status.systemProxy,
    mixedPort: engine.status.mixedPort,
    ipv6Leak: effectiveIpv6Leak,
    fakeIpEnabled: shield.fakeIpEnabled,
  });

  const busy = isProbing || exitProfile.loading;
  const handleRefresh = () => {
    void exitProfile.refresh();
    if (shield.mihomoConnected) onProbe();
  };

  return (
    <div className="flex flex-col gap-3">
      <EngineToggleRow engine={engine} verifying={busy && engine.status.phase === "running"} />

      <div className="grid gap-3 md:grid-cols-[minmax(0,0.92fr)_minmax(0,1.28fr)]">
        <section className="glass-card relative h-[508px] rounded-2xl md:min-h-[508px] md:h-auto">
          <div className="absolute inset-3">
            <LinePicker />
          </div>
        </section>

        <div className="flex min-w-0 flex-col gap-3">
          <section className="glass-card flex min-h-[346px] flex-col rounded-2xl px-4 pb-3.5 pt-3">
            <div className="mb-2.5 flex shrink-0 items-center justify-between gap-2">
              <SegmentedControl
                label="视图切换"
                size="sm"
                value={rightView}
                options={RIGHT_VIEWS}
                onChange={setRightView}
              />
              <button
                type="button"
                onClick={handleRefresh}
                disabled={busy}
                title="刷新出口 IP、AI 分流、纯净度与防泄露验真"
                className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[11.5px] font-medium text-zinc-200 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 text-emerald-400 ${busy ? "animate-spin" : ""}`} />
                {busy ? "探测中" : "刷新验真"}
              </button>
            </div>

            {rightView === "exit" ? (
              <ExitProfilePanel
                profile={exitProfile.profile}
                loading={exitProfile.loading}
                error={exitProfile.error}
                onRefresh={handleRefresh}
              />
            ) : (
              <div className="flex min-h-0 flex-1 flex-col">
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
                    {shield.localDownTotal > 0
                      ? `本次 ↓${formatBytes(shield.localDownTotal)} · ↑${formatBytes(shield.localUpTotal)}`
                      : head
                        ? head.subtitle
                        : "本机实时流量"}
                  </span>
                </div>
                <div ref={chartRef} className="mt-2 h-[220px] min-h-0 flex-1">
                  <SparklineChart data={chart} height={chartHeight} compact formatValue={formatSpeedInline} />
                </div>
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
                    ? `±${Math.round(snapshot.jitterMs)}ms · 丢包 ${snapshot.packetLossPct}%`
                    : "未接管"
              }
            />
            <Tile
              label="实时速率"
              onClick={() => setRightView((v) => (v === "telemetry" ? "exit" : "telemetry"))}
              title="点击切换实时流量曲线"
              value={
                <span className="flex items-baseline gap-1 truncate">
                  <span className="text-[11px] text-emerald-400">↓</span>
                  <span>{down.value}</span>
                  <span className="text-[11px] font-normal text-zinc-400">{down.unit}</span>
                </span>
              }
              detail={`上传 ${up.value} ${up.unit}`}
            />
            <Tile
              label="防泄露盾"
              value={
                <>
                  {shieldView.tone === "emerald" ? (
                    <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
                  ) : shieldView.tone === "rose" ? (
                    <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" />
                  ) : shieldView.tone === "amber" ? (
                    <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400" />
                  ) : null}
                  <span className={`truncate font-sans text-[14px] ${SHIELD_TEXT[shieldView.tone] ?? "text-zinc-300"}`}>
                    {shieldView.title}
                  </span>
                </>
              }
              detail={shieldView.detail}
            />
          </div>

          {live && <SubscriptionQuota live={live} shield={shield} />}
        </div>
      </div>
    </div>
  );
};
