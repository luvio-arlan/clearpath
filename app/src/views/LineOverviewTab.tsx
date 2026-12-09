import React, { useMemo } from "react";
import { Activity, ShieldAlert, ShieldCheck, Zap } from "lucide-react";
import { LinePicker } from "../components/engine/LinePicker";
import { SubscriptionQuota } from "../components/engine/SubscriptionQuota";
import { SparklineChart } from "../components/SparklineChart";
import { useElementHeight } from "../hooks/useElementHeight";
import { formatSpeed, formatSpeedInline } from "../lib/format";
import { lineHeadline } from "../lib/lines";
import type { SubscriptionLive } from "../types/subscription";
import type { TelemetrySnapshot } from "../types/telemetry";

const Tile: React.FC<{ label: string; value: React.ReactNode; detail: string }> = ({ label, value, detail }) => (
  <div className="glass-card min-w-0 rounded-2xl px-3.5 py-3">
    <div className="text-[11px] text-zinc-500">{label}</div>
    <div className="mt-1 flex h-5 items-center gap-1 font-mono-num text-[16px] font-semibold leading-none text-zinc-100">{value}</div>
    <div className="mt-1 truncate font-mono-num text-[11px] text-zinc-400">{detail}</div>
  </div>
);

interface LineOverviewTabProps {
  snapshot: TelemetrySnapshot;
  live: SubscriptionLive;
  isProbing: boolean;
  onProbe: () => void;
}

/** Overview for hostless use: every number here is measured locally through the user's own line. */
export const LineOverviewTab: React.FC<LineOverviewTabProps> = ({ snapshot, live, isProbing, onProbe }) => {
  const [chartRef, chartHeight] = useElementHeight<HTMLDivElement>(150);
  const head = lineHeadline(live);
  const shield = snapshot.localShield;
  const down = formatSpeed(shield.localDownBps);
  const up = formatSpeed(shield.localUpBps);
  const chart = useMemo(
    () => snapshot.history.map((pt) => ({ ts: pt.ts, primary: pt.localDownBps, secondary: pt.localUpBps })),
    [snapshot.history]
  );
  const shieldOk = shield.ipv6Leak === false && shield.tunEnabled === true;
  const shieldAlert = shield.ipv6Leak === true || (shield.ipv6Leak === false && shield.tunEnabled === false);

  return (
    <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.12fr)]">
      <section className="glass-card relative h-[460px] rounded-2xl md:h-auto">
        <div className="absolute inset-3">
          <LinePicker />
        </div>
      </section>

      <div className="flex min-w-0 flex-col gap-3">
        <section className="glass-card flex h-[248px] flex-col rounded-2xl px-4 pb-2 pt-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-baseline gap-3 font-mono-num">
              <span className="flex items-baseline gap-1">
                <span className="text-[12px] text-emerald-400">↓</span>
                <span className="text-[26px] font-semibold leading-none tracking-tight text-zinc-50">{down.value}</span>
                <span className="text-[11px] text-zinc-400">{down.unit}</span>
              </span>
              <span className="flex items-baseline gap-1">
                <span className="text-[11px] text-sky-400">↑</span>
                <span className="text-[16px] font-medium text-zinc-200">{up.value}</span>
                <span className="text-[11px] text-zinc-500">{up.unit}</span>
              </span>
            </div>
            <button
              type="button"
              onClick={onProbe}
              disabled={isProbing || !live.mihomoConnected}
              title="AI 连通性与防泄露端到端验真"
              className="lg-glass-pill inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 text-[12px] font-medium text-zinc-200 disabled:opacity-50"
            >
              {isProbing ? <Activity className="h-3.5 w-3.5 animate-spin text-emerald-400" /> : <Zap className="h-3.5 w-3.5 text-emerald-400" />}
              验真测速
            </button>
          </div>
          <div className="mt-1 truncate text-[11.5px] text-zinc-500">本机实时流量 · {head.subtitle}</div>
          <div ref={chartRef} className="mt-2 min-h-0 flex-1">
            <SparklineChart data={chart} height={chartHeight} compact formatValue={formatSpeedInline} />
          </div>
        </section>

        <div className="grid grid-cols-3 gap-2">
          <Tile
            label="延迟 / 抖动"
            value={snapshot.rttMs != null ? `${Math.round(snapshot.rttMs)}ms` : "--"}
            detail={live.mihomoConnected ? `±${snapshot.jitterMs}ms · 丢包 ${snapshot.packetLossPct}%` : "未接管"}
          />
          <Tile
            label="连接"
            value={`${shield.activeConnections}`}
            detail={`代理 ${shield.proxyConnections} · 直连 ${shield.directConnections}`}
          />
          <Tile
            label="防泄露盾"
            value={
              shieldOk ? (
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
            detail={shield.mihomoConnected ? `TUN · ${shield.tunStack ?? "mixed"}` : "内核未连接"}
          />
        </div>

        <SubscriptionQuota live={live} shield={shield} />
      </div>
    </div>
  );
};
