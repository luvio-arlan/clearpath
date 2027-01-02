import type React from "react";
import { memo, useMemo } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { ExitProfilePanel, type ShieldBadge } from "../components/engine/ExitProfilePanel";
import { LinePicker } from "../components/engine/LinePicker";
import { SubscriptionFooter } from "../components/engine/SubscriptionQuota";
import { DOWN_COLOR, TrafficChart, UP_COLOR } from "../components/charts/TrafficChart";
import { useElementHeight } from "../hooks/useElementHeight";
import type { useExitProfile } from "../hooks/useExitProfile";
import type { EngineStatus } from "../types/engine";
import { useCurrentLineDelay } from "../hooks/useLines";
import { useThroughput } from "../hooks/useLiveTraffic";
import { describeShieldTile } from "../lib/exitProfile";
import { LATENCY_DOT, latencyGrade } from "../lib/latency";
import { describeQuota, type QuotaView } from "../lib/lines";
import { formatBytes, formatSpeed } from "../lib/format";
import type { SubscriptionLive } from "../types/subscription";
import type { ProxySnapshot } from "../types/telemetry";

/** 图标代替文字标签，名称留给读屏与提示。 */
const Metric: React.FC<{ label: string; mark: React.ReactNode; value: string; unit?: string; title?: string }> = ({ label, mark, value, unit, title }) => (
  <div title={title ?? label} className="flex min-w-0 items-baseline gap-1 font-mono-num leading-none">
    <span className="sr-only">{label}</span>
    <span aria-hidden="true" className="mr-0.5 shrink-0 self-center">
      {mark}
    </span>
    <span className="truncate rate-number font-medium tracking-tight text-zinc-50">{value}</span>
    {unit && <span className="shrink-0 text-[11px] text-zinc-500">{unit}</span>}
  </div>
);

// 本机代理视角：速率来自 Mihomo 1Hz 流（后端环形缓冲回填），延迟取当前出站线路实测，均与左侧 VPS 节点选择无关。
const TrafficCard: React.FC<{ snapshot: ProxySnapshot | null; isDirect: boolean; live: SubscriptionLive | null }> = ({ snapshot, isDirect, live }) => {
  const [chartRef, chartHeight] = useElementHeight<HTMLDivElement>(96);
  const shield = snapshot?.localShield;
  const { data, tip } = useThroughput(undefined, true, snapshot);
  const lineDelay = useCurrentLineDelay(live);
  const down = tip ? formatSpeed(tip.down) : { value: "—", unit: "" };
  const up = tip ? formatSpeed(tip.up) : { value: "—", unit: "" };
  const session =
    shield && (shield.localDownTotal > 0 || shield.localUpTotal > 0)
      ? `本次累计 ↓${formatBytes(shield.localDownTotal)} · ↑${formatBytes(shield.localUpTotal)}`
      : undefined;
  const rtt = isDirect ? null : lineDelay;
  const latency = isDirect
    ? { value: "直连", unit: undefined }
    : rtt == null
      ? { value: "--", unit: undefined }
      : rtt === 0
        ? { value: "超时", unit: undefined }
        : { value: String(Math.round(rtt)), unit: "ms" };

  return (
    <section aria-label="实时流量" className="glass-card traffic-panel flex min-h-0 flex-1 flex-col gap-4 rounded-2xl p-6">
      <div className="grid shrink-0 grid-cols-3 gap-3">
        <Metric label="下载" mark={<ArrowDown size={15} style={{ color: DOWN_COLOR }} />} value={down.value} unit={down.unit} title={session} />
        <Metric label="上传" mark={<ArrowUp size={15} style={{ color: UP_COLOR }} />} value={up.value} unit={up.unit} title={session} />
        <Metric
          label="延迟"
          mark={<span className={`block h-1.5 w-1.5 rounded-full ${rtt != null ? LATENCY_DOT[latencyGrade(rtt)] : "bg-zinc-500"}`} />}
          value={latency.value}
          unit={latency.unit}
          title={isDirect ? undefined : "当前线路最近一次实测，点「测速」刷新"}
        />
      </div>
      <div ref={chartRef} className="relative min-h-0 flex-1 overflow-y-clip">
        {data.length > 1 ? (
          <TrafficChart data={data} height={chartHeight} nativeTraffic />
        ) : (
          <div className="flex h-full items-center justify-center text-[12px] text-zinc-500">正在等待流量数据…</div>
        )}
      </div>
    </section>
  );
};

// 遥测每次都会带回新对象。只按面板可见的标量刷新，线路目录和搜索状态仍由 LinePicker 自行订阅。
const ExitPanel = memo(ExitProfilePanel);
const NO_QUOTA: QuotaView = { used: 0, total: 0, remaining: 0, pct: 0, expireDays: null };
const OverviewLines = memo(function OverviewLines({ direct, profileName, ...quota }: { direct: boolean; profileName: string } & QuotaView) {
  return <LinePicker direct={direct} footer={quota.total > 0 ? <SubscriptionFooter profileName={profileName} quota={quota} /> : null} />;
});

interface LivePanelsProps {
  status: EngineStatus;
  snapshot: ProxySnapshot | null;
  live: SubscriptionLive | null;
  isDirect: boolean;
  showLive: boolean;
  preparing: boolean;
  busy: boolean;
  exitProfile: ReturnType<typeof useExitProfile>;
}

export function LivePanels({ status, snapshot, live, isDirect, showLive, preparing, busy, exitProfile }: LivePanelsProps) {
  const shield = snapshot?.localShield;
  const ipv6Src = exitProfile.profile ?? shield;
  const shieldView = describeShieldTile({
    connected: Boolean(shield?.mihomoConnected),
    isDirect,
    tunEnabled: shield?.tunEnabled,
    tunStack: shield?.tunStack,
    systemProxy: status.systemProxy,
    mixedPort: status.mixedPort,
    ipv6Leak: ipv6Src?.ipv6Leak,
    ipv6Status: ipv6Src?.ipv6Status,
    ipv6Summary: ipv6Src?.ipv6Summary,
    fakeIpEnabled: shield?.fakeIpEnabled,
  });
  const shieldBadge = useMemo<ShieldBadge>(
    () => ({ label: shieldView.title, tone: shieldView.tone, detail: shieldView.detail }),
    [shieldView.title, shieldView.tone, shieldView.detail],
  );
  if (preparing) return null;
  return (
    <>
      <section className="glass-card line-panel flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl p-4">
        <OverviewLines direct={isDirect} profileName={live?.profileName ?? ""} {...(describeQuota(live?.userInfo, Date.now()) ?? NO_QUOTA)} />
      </section>
      <div className="dashboard-stack flex min-h-0 min-w-0 flex-col">
        <section className="glass-card exit-panel flex min-h-0 flex-col overflow-hidden rounded-2xl">
          <ExitPanel profile={exitProfile.profile} loading={busy} error={exitProfile.error} onRefresh={exitProfile.refresh} shield={shieldBadge} />
        </section>
        {showLive && <TrafficCard snapshot={snapshot} isDirect={isDirect} live={live} />}
      </div>
    </>
  );
}
