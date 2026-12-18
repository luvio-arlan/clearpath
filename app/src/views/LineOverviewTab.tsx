import brandIcon from "../../src-tauri/icons/128x128.png";
import type React from "react";
import { Plus, Rss } from "lucide-react";
import { NetworkSummary } from "../components/engine/NetworkSummary";
import { CardHeader, RegionMark } from "../components/ui/Primitives";
import { cleanLabel } from "../lib/display";
import { EngineToggleRow } from "../components/engine/EngineToggleRow";
import { ExitProfilePanel, type ShieldBadge } from "../components/engine/ExitProfilePanel";
import { LinePicker } from "../components/engine/LinePicker";
import { SubscriptionFooter } from "../components/engine/SubscriptionQuota";
import { DOWN_COLOR, TrafficChart, UP_COLOR } from "../components/charts/TrafficChart";
import { useElementHeight } from "../hooks/useElementHeight";
import { useEngine } from "../hooks/useEngine";
import { useExitProfile } from "../hooks/useExitProfile";
import { useCurrentLineDelay } from "../hooks/useLines";
import { useLiveTraffic } from "../hooks/useLiveTraffic";
import { normalizeMode } from "../lib/engine";
import { describeShieldTile } from "../lib/exitProfile";
import { LATENCY_DOT, latencyGrade } from "../lib/latency";
import { formatBytes, formatCheckedAt, formatSpeed } from "../lib/format";
import { isFreshSample } from "../lib/trafficChart";
import type { SubscriptionLive, SubscriptionProfile } from "../types/subscription";
import type { TelemetrySnapshot } from "../types/telemetry";

const Metric: React.FC<{ label: string; dot: React.ReactNode; value: string; unit?: string; title?: string }> = ({ label, dot, value, unit, title }) => (
  <div title={title} className="min-w-0">
    <div className="flex h-4 items-center gap-1.5 text-[11.5px] text-zinc-500">
      {dot}
      {label}
    </div>
    <div className="mt-1 flex min-w-0 items-baseline gap-1 font-mono-num leading-none">
      <span className="truncate rate-number font-semibold tracking-tight text-zinc-50">{value}</span>
      {unit && <span className="shrink-0 text-[11.5px] text-zinc-400">{unit}</span>}
    </div>
  </div>
);

const swatch = (color: string) => <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: color }} />;

// 本机代理视角：速率来自 Mihomo 1Hz 流（后端环形缓冲回填），延迟取当前出站线路实测，均与左侧 VPS 节点选择无关。
const TrafficCard: React.FC<{ shield?: TelemetrySnapshot["localShield"]; isDirect: boolean }> = ({ shield, isDirect }) => {
  const [chartRef, chartHeight] = useElementHeight<HTMLDivElement>(96);
  const data = useLiveTraffic();
  const lineDelay = useCurrentLineDelay();
  const tip = data[data.length - 1];
  const fresh = tip && isFreshSample(tip.ts, Date.now()) ? tip : null;
  const down = formatSpeed(fresh ? fresh.down : shield?.mihomoConnected ? shield.localDownBps : 0);
  const up = formatSpeed(fresh ? fresh.up : shield?.mihomoConnected ? shield.localUpBps : 0);
  const session =
    shield && (shield.localDownTotal > 0 || shield.localUpTotal > 0)
      ? `本次累计 ↓${formatBytes(shield.localDownTotal)} · ↑${formatBytes(shield.localUpTotal)}`
      : undefined;
  const rtt = isDirect ? null : lineDelay;
  const latency = isDirect
    ? { value: "直连", unit: undefined }
    : rtt == null
      ? { value: "--", unit: undefined }
      : { value: String(Math.round(rtt)), unit: "ms" };

  return (
    <section aria-label="实时流量" className="glass-card traffic-panel flex min-h-0 flex-1 flex-col gap-3 rounded-2xl px-5 py-4">
      <div className="traffic-title flex items-center gap-2">
        <h2 className="truncate text-[14px] font-semibold text-zinc-100">实时流量</h2>
        <span className="ml-auto shrink-0 text-[12px] text-zinc-500">最近 60 秒</span>
      </div>
      <div className="grid shrink-0 grid-cols-3 gap-3">
        <Metric label="下载" dot={swatch(DOWN_COLOR)} value={down.value} unit={down.unit} title={session} />
        <Metric label="上传" dot={swatch(UP_COLOR)} value={up.value} unit={up.unit} title={session} />
        <Metric
          label="延迟"
          dot={<span className={`h-1.5 w-1.5 shrink-0 rounded-full ${rtt != null ? LATENCY_DOT[latencyGrade(rtt)] : "bg-zinc-500"}`} />}
          value={latency.value}
          unit={latency.unit}
          title={isDirect ? undefined : "当前线路最近一次实测，点「测速」刷新"}
        />
      </div>
      <div ref={chartRef} className="relative min-h-0 flex-1">
        {data.length > 1 ? (
          <TrafficChart data={data} height={chartHeight} />
        ) : (
          <div className="flex h-full items-center justify-center text-[12px] text-zinc-500">正在等待流量数据…</div>
        )}
      </div>
    </section>
  );
};

interface LineOverviewTabProps {
  pro: boolean;
  loading: boolean;
  profile?: SubscriptionProfile;
  snapshot: TelemetrySnapshot | null;
  live: SubscriptionLive | null;
  isProbing: boolean;
  onProbe: () => void;
  onImport: () => void;
  onProfiles: () => void;
}

const ConnectionPlan: React.FC<{ profile?: SubscriptionProfile; engine: ReturnType<typeof useEngine> }> = ({ profile, engine }) => {
  const { status } = engine;
  const capture = status.tunEnabled ? "虚拟网卡" : status.systemProxy ? "系统代理" : `仅端口 ${status.mixedPort}`;
  const details = [
    ["接入方式", capture],
    ["配置来源", profile?.hasUrl ? "订阅链接" : "本地配置"],
    ["上次更新", formatCheckedAt(profile?.updatedAt)?.relative ?? "—"],
  ];
  return (
    <section className="glass-card flex min-h-0 flex-col gap-4 rounded-2xl p-5">
      <CardHeader title="连接设置" />
      <dl className="divide-y divide-hairline">
        {details.map(([label, text]) => (
          <div key={label} className="flex h-12 items-center gap-3 text-[13px]">
            <dt className="shrink-0 text-zinc-400">{label}</dt>
            <dd className="ml-auto truncate font-medium">{text}</dd>
          </div>
        ))}
      </dl>
      {profile?.lastError && (
        <div role="status" className="truncate text-[12px] text-amber-300" title={profile.lastError}>
          上次更新失败，仍使用本地副本
        </div>
      )}
    </section>
  );
};

const ProfilePreview: React.FC<{ profile: SubscriptionProfile }> = ({ profile }) => (
  <section className="glass-card flex min-h-0 min-w-0 flex-1 flex-col gap-3 rounded-2xl p-5">
    <CardHeader
      title={cleanLabel(profile.name)}
      subtitle={`${profile.nodeCount} 条线路 · 连接后可切换`}
      accessory={<Rss size={17} className="text-zinc-400" />}
    />
    <div className="min-h-0 flex-1 divide-y divide-hairline overflow-y-auto">
      {profile.nodes.slice(0, 30).map((node) => (
        <div key={node.index} className="flex h-12 items-center gap-3">
          <RegionMark flag={node.flag} />
          <span className="truncate text-[13px] text-zinc-200">{cleanLabel(node.name)}</span>
        </div>
      ))}
      {profile.nodes.length > 30 && <div className="py-3 text-[12px] text-zinc-500">另有 {profile.nodes.length - 30} 条线路</div>}
    </div>
  </section>
);

export const LineOverviewTab: React.FC<LineOverviewTabProps> = ({ pro, loading, profile, snapshot, live, isProbing, onProbe, onImport, onProfiles }) => {
  const engine = useEngine(onProbe);
  const mode = normalizeMode(engine.status.mode);
  const running = engine.status.phase === "running";
  const showLive = running || (engine.status.phase === "unsupported" && !!snapshot?.localShield.mihomoConnected);
  const exitProfile = useExitProfile(
    engine.ready && showLive ? `${engine.status.phase}|${mode}|${engine.status.profileId ?? ""}|${live?.proxyName ?? ""}` : null,
  );
  const shield = snapshot?.localShield;
  const isDirect = running && mode === "direct";
  const ipv6Src = exitProfile.profile ?? shield;
  const shieldView = describeShieldTile({
    connected: Boolean(shield?.mihomoConnected),
    isDirect,
    tunEnabled: shield?.tunEnabled,
    tunStack: shield?.tunStack,
    systemProxy: engine.status.systemProxy,
    mixedPort: engine.status.mixedPort,
    ipv6Leak: ipv6Src?.ipv6Leak,
    ipv6Status: ipv6Src?.ipv6Status,
    ipv6Summary: ipv6Src?.ipv6Summary,
    fakeIpEnabled: shield?.fakeIpEnabled,
  });
  const shieldBadge: ShieldBadge = { label: shieldView.title, tone: shieldView.tone, detail: shieldView.detail };
  const busy = isProbing || exitProfile.loading;
  const handleRefresh = exitProfile.refresh;

  if (loading && !profile && !live && !showLive)
    return (
      <div role="status" className="page-loading">
        正在读取订阅…
      </div>
    );
  if (!profile && !live && !showLive && !engine.pending && !engine.status.profileId && !pro && engine.ready) {
    return (
      <section className="glass-card flex flex-1 flex-col items-center justify-center gap-5 rounded-2xl p-6 text-center">
        <img src={brandIcon} alt="" width={64} height={64} />
        <div className="flex flex-col gap-2">
          <h2 className="text-[24px] font-semibold tracking-tight">导入第一份订阅</h2>
          <p className="text-[13px] text-zinc-400">使用你的订阅链接、配置文本或本地文件。</p>
        </div>
        <button type="button" onClick={onImport} className="lg-cta inline-flex h-12 items-center gap-2 rounded-xl px-6 text-[14px] font-medium">
          <Plus size={16} />
          导入订阅
        </button>
      </section>
    );
  }

  const details = { profile: exitProfile.profile, loading: busy, error: exitProfile.error, onRefresh: handleRefresh };
  const lines =
    !showLive && profile ? (
      <ProfilePreview profile={profile} />
    ) : (
      <section className="glass-card line-panel flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl p-4">
        <LinePicker primaryOnly={!pro} footer={pro && live ? <SubscriptionFooter live={live} /> : null} />
      </section>
    );
  const traffic = showLive ? <TrafficCard shield={shield} isDirect={isDirect} /> : null;
  return (
    <div className="dashboard flex min-h-0 flex-1 flex-col">
      <EngineToggleRow engine={engine} variant="hero" verifying={busy && running} onProfiles={onProfiles} />
      <div className="dashboard-grid grid min-h-0 flex-1 grid-cols-2 grid-rows-1">
        {lines}
        <div className="dashboard-stack flex min-h-0 min-w-0 flex-col">
          {pro ? (
            <section className="glass-card exit-panel flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl">
              <ExitProfilePanel {...details} shield={shieldBadge} />
            </section>
          ) : (
            traffic
          )}
          {pro ? traffic : showLive ? <NetworkSummary {...details} direct={isDirect} /> : <ConnectionPlan profile={profile} engine={engine} />}
        </div>
      </div>
    </div>
  );
};
