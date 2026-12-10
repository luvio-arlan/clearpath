import React, { useMemo } from "react";
import { EngineToggleRow } from "../components/engine/EngineToggleRow";
import { ExitProfilePanel, type ShieldBadge } from "../components/engine/ExitProfilePanel";
import { LinePicker } from "../components/engine/LinePicker";
import { SubscriptionFooter } from "../components/engine/SubscriptionQuota";
import { DOWN_COLOR, TrafficChart, UP_COLOR } from "../components/TrafficChart";
import { useElementHeight } from "../hooks/useElementHeight";
import { useEngine } from "../hooks/useEngine";
import { useExitProfile } from "../hooks/useExitProfile";
import { useLiveTraffic } from "../hooks/useLiveTraffic";
import { normalizeMode } from "../lib/engine";
import { describeShieldTile } from "../lib/exitProfile";
import { LATENCY_DOT, latencyGrade } from "../lib/latency";
import { formatBytes, formatSpeed } from "../lib/format";
import { LIVE_GAP_MS, mergeTrafficSeries } from "../lib/trafficChart";
import type { SubscriptionLive } from "../types/subscription";
import type { TelemetrySnapshot } from "../types/telemetry";

const Metric: React.FC<{ label: string; dot: React.ReactNode; value: string; unit?: string; title?: string }> = ({ label, dot, value, unit, title }) => (
  <div title={title} className="min-w-0">
    <div className="flex h-4 items-center gap-1.5 text-[11.5px] text-zinc-500">
      {dot}
      {label}
    </div>
    <div className="mt-1 flex min-w-0 items-baseline gap-1 font-mono-num leading-none">
      <span className="truncate text-[19px] font-semibold tracking-tight text-zinc-50">{value}</span>
      {unit && <span className="shrink-0 text-[11.5px] text-zinc-400">{unit}</span>}
    </div>
  </div>
);

const swatch = (color: string) => <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: color }} />;

const TrafficCard: React.FC<{ snapshot: TelemetrySnapshot; isDirect: boolean }> = ({ snapshot, isDirect }) => {
  const [chartRef, chartHeight] = useElementHeight<HTMLDivElement>(96);
  const shield = snapshot.localShield;
  const live = useLiveTraffic();
  const history = useMemo(() => snapshot.history.map((pt) => ({ ts: pt.ts, down: pt.localDownBps, up: pt.localUpBps })), [snapshot.history]);
  const data = useMemo(() => mergeTrafficSeries(history, live), [history, live]);
  const tip = live[live.length - 1];
  const fresh = tip && shield.mihomoConnected && Date.now() - tip.ts <= LIVE_GAP_MS ? tip : null;
  const down = formatSpeed(fresh ? fresh.down : shield.localDownBps);
  const up = formatSpeed(fresh ? fresh.up : shield.localUpBps);
  const session = shield.localDownTotal > 0 ? `本次累计 ↓${formatBytes(shield.localDownTotal)} · ↑${formatBytes(shield.localUpTotal)}` : undefined;
  const rtt = snapshot.rttMs;
  const latency = isDirect ? { value: "直连", unit: undefined } : rtt == null || !shield.mihomoConnected ? { value: "--", unit: undefined } : { value: String(Math.round(rtt)), unit: "ms" };

  return (
    <section className="glass-card flex min-h-[176px] flex-1 flex-col gap-3 rounded-2xl px-4 pb-3 pt-3.5 [@media(max-height:700px)]:min-h-[148px] [@media(max-height:700px)]:gap-2">
      <div className="grid shrink-0 grid-cols-3 gap-3">
        <Metric label="下载" dot={swatch(DOWN_COLOR)} value={down.value} unit={down.unit} title={session} />
        <Metric label="上传" dot={swatch(UP_COLOR)} value={up.value} unit={up.unit} title={session} />
        <Metric
          label="延迟"
          dot={<span className={`h-1.5 w-1.5 shrink-0 rounded-full ${rtt != null && !isDirect ? LATENCY_DOT[latencyGrade(rtt)] : "bg-zinc-500"}`} />}
          value={latency.value}
          unit={latency.unit}
          title={shield.mihomoConnected && !isDirect ? `抖动 ±${Math.round(snapshot.jitterMs)}ms · 丢包 ${snapshot.packetLossPct}%` : undefined}
        />
      </div>
      <div ref={chartRef} className="relative min-h-0 flex-1">
        {data.length > 1 ? (
          <TrafficChart data={data} height={chartHeight} />
        ) : (
          <div className="flex h-full items-center justify-center text-[12px] text-zinc-500">开启代理后记录实时流量</div>
        )}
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
  const shieldBadge: ShieldBadge = {
    label: shieldView.tone === "emerald" && shieldView.title !== "TUN 守护" ? `TUN ${shieldView.title}` : shieldView.title,
    tone: shieldView.tone,
    detail: `防泄露 · ${shieldView.detail}`,
  };

  const busy = isProbing || exitProfile.loading;
  const handleRefresh = () => {
    void exitProfile.refresh();
    if (shield.mihomoConnected) onProbe();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <EngineToggleRow engine={engine} variant="hero" verifying={busy && engine.status.phase === "running"} />

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,0.92fr)_minmax(0,1.28fr)] gap-3">
        <div className="flex min-h-0 min-w-0 flex-col gap-3">
          <section className="glass-card flex min-h-[200px] shrink grow-0 basis-auto flex-col overflow-hidden rounded-2xl p-3">
            <LinePicker footer={live ? <SubscriptionFooter live={live} /> : null} />
          </section>
          <TrafficCard snapshot={snapshot} isDirect={isDirect} />
        </div>

        <section className="glass-card flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl px-4 pb-4 pt-3 [@media(max-height:700px)]:pb-3">
          <ExitProfilePanel profile={exitProfile.profile} loading={busy} error={exitProfile.error} shield={shieldBadge} onRefresh={handleRefresh} />
        </section>
      </div>
    </div>
  );
};
