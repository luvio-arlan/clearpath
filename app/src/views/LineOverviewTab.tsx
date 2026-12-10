import React, { useMemo } from "react";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { EngineToggleRow } from "../components/engine/EngineToggleRow";
import { ExitProfilePanel } from "../components/engine/ExitProfilePanel";
import { LinePicker } from "../components/engine/LinePicker";
import { SubscriptionFooter } from "../components/engine/SubscriptionQuota";
import { SparklineChart } from "../components/SparklineChart";
import { useElementHeight } from "../hooks/useElementHeight";
import { useEngine } from "../hooks/useEngine";
import { useExitProfile } from "../hooks/useExitProfile";
import { normalizeMode } from "../lib/engine";
import { describeShieldTile } from "../lib/exitProfile";
import { LATENCY_DOT, latencyGrade } from "../lib/latency";
import { formatBytes, formatSpeed, formatSpeedInline } from "../lib/format";
import type { SubscriptionLive } from "../types/subscription";
import type { TelemetrySnapshot } from "../types/telemetry";

const SHIELD_TEXT: Record<string, string> = {
  emerald: "text-emerald-300",
  sky: "text-sky-300",
  amber: "text-amber-300",
  rose: "text-rose-300",
  zinc: "text-zinc-300",
};

const Stat: React.FC<{ label: string; value: React.ReactNode; detail: string; title?: string }> = ({ label, value, detail, title }) => (
  <div title={title} className="glass-card min-w-0 rounded-2xl px-4 py-3">
    <div className="text-[11px] text-zinc-500">{label}</div>
    <div className="mt-1.5 flex h-5 min-w-0 items-center gap-1.5 font-mono-num text-[16px] font-semibold leading-none text-zinc-50">
      {value}
    </div>
    <div className="mt-1.5 truncate font-mono-num text-[11px] text-zinc-400">{detail}</div>
  </div>
);

const TrafficCard: React.FC<{ snapshot: TelemetrySnapshot }> = ({ snapshot }) => {
  const [chartRef, chartHeight] = useElementHeight<HTMLDivElement>(72);
  const shield = snapshot.localShield;
  const chart = useMemo(
    () => snapshot.history.map((pt) => ({ ts: pt.ts, primary: pt.localDownBps, secondary: pt.localUpBps })),
    [snapshot.history]
  );
  return (
    <section className="glass-card flex min-h-[112px] flex-1 flex-col rounded-2xl px-4 pb-1.5 pt-2.5">
      <div className="flex items-baseline justify-between gap-2 text-[11px]">
        <span className="text-zinc-500">实时流量</span>
        <span className="truncate font-mono-num text-zinc-500">
          {shield.localDownTotal > 0 ? `本次 ↓${formatBytes(shield.localDownTotal)} · ↑${formatBytes(shield.localUpTotal)}` : "开启代理后记录"}
        </span>
      </div>
      <div ref={chartRef} className="min-h-0 flex-1">
        <SparklineChart data={chart} height={chartHeight} compact showGrid={false} formatValue={formatSpeedInline} />
      </div>
    </section>
  );
};

interface LineOverviewTabProps {
  snapshot: TelemetrySnapshot;
  live: SubscriptionLive | null;
  isProbing: boolean;
  onProbe: () => void;
}

export const LineOverviewTab: React.FC<LineOverviewTabProps> = ({ snapshot, live, isProbing, onProbe }) => {
  const engine = useEngine(onProbe);
  const mode = normalizeMode(engine.status.mode);
  const exitProfile = useExitProfile(`${engine.status.phase}|${mode}|${live?.proxyName ?? ""}`);

  const shield = snapshot.localShield;
  const down = formatSpeed(shield.localDownBps);
  const up = formatSpeed(shield.localUpBps);
  const isDirect = engine.status.phase === "running" && mode === "direct";
  const shieldView = describeShieldTile({
    connected: shield.mihomoConnected,
    isDirect,
    tunEnabled: shield.tunEnabled,
    tunStack: shield.tunStack,
    systemProxy: engine.status.systemProxy,
    mixedPort: engine.status.mixedPort,
    ipv6Leak: exitProfile.profile?.ipv6Leak ?? shield.ipv6Leak,
    fakeIpEnabled: shield.fakeIpEnabled,
  });
  const ShieldIcon = shieldView.tone === "emerald" ? ShieldCheck : shieldView.tone === "zinc" ? null : ShieldAlert;

  const busy = isProbing || exitProfile.loading;
  const handleRefresh = () => {
    void exitProfile.refresh();
    if (shield.mihomoConnected) onProbe();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <EngineToggleRow engine={engine} variant="hero" verifying={busy && engine.status.phase === "running"} />

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,0.9fr)_minmax(0,1.3fr)] gap-3">
        <div className="flex min-h-0 min-w-0 flex-col gap-3">
          <section className="glass-card flex min-h-[220px] shrink grow-0 basis-auto flex-col overflow-hidden rounded-2xl p-3">
            <LinePicker footer={live ? <SubscriptionFooter live={live} /> : null} />
          </section>
          <TrafficCard snapshot={snapshot} />
        </div>

        <div className="flex min-h-0 min-w-0 flex-col gap-3">
          <section className="glass-card flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl px-4 pb-4 pt-3">
            <ExitProfilePanel
              profile={exitProfile.profile}
              loading={busy}
              error={exitProfile.error}
              onRefresh={handleRefresh}
            />
          </section>

          <div className="grid shrink-0 grid-cols-3 gap-3">
            <Stat
              label="延迟 / 抖动"
              value={
                isDirect || snapshot.rttMs == null ? (
                  isDirect ? "直连" : "--"
                ) : (
                  <>
                    <span className={`h-2 w-2 shrink-0 rounded-full ${LATENCY_DOT[latencyGrade(snapshot.rttMs)]}`} />
                    {Math.round(snapshot.rttMs)}ms
                  </>
                )
              }
              detail={
                isDirect
                  ? "未经过代理线路"
                  : shield.mihomoConnected
                    ? `±${Math.round(snapshot.jitterMs)}ms · 丢包 ${snapshot.packetLossPct}%`
                    : "开启代理后测量"
              }
            />
            <Stat
              label="实时速率"
              title={shield.localDownTotal > 0 ? `本次累计 ↓${formatBytes(shield.localDownTotal)} · ↑${formatBytes(shield.localUpTotal)}` : undefined}
              value={
                <span className="flex min-w-0 items-baseline gap-1 truncate">
                  <span className="text-[11px] text-emerald-400">↓</span>
                  <span>{down.value}</span>
                  <span className="text-[11px] font-normal text-zinc-400">{down.unit}</span>
                </span>
              }
              detail={`↑ ${up.value} ${up.unit}`}
            />
            <Stat
              label="防泄露"
              value={
                <>
                  {ShieldIcon && <ShieldIcon className={`h-4 w-4 shrink-0 ${SHIELD_TEXT[shieldView.tone]}`} />}
                  <span className={`truncate font-sans text-[14.5px] ${SHIELD_TEXT[shieldView.tone] ?? "text-zinc-300"}`}>
                    {shieldView.title}
                  </span>
                </>
              }
              detail={shieldView.detail}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
