import { overviewPlaceholder } from "../components/profiles/FirstSubscription";
import type React from "react";
import { memo, useMemo, useState } from "react";
import { useVisibleInterval } from "../hooks/useVisibleInterval";
import { ArrowDown, ArrowUp, Rss } from "lucide-react";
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
import { useThroughput } from "../hooks/useLiveTraffic";
import { normalizeMode } from "../lib/engine";
import { describeShieldTile } from "../lib/exitProfile";
import { LATENCY_DOT, latencyGrade } from "../lib/latency";
import { describeQuota, type QuotaView } from "../lib/lines";
import { formatBytes, formatCheckedAt, formatSpeed } from "../lib/format";
import type { SubscriptionLive, SubscriptionProfile } from "../types/subscription";
import type { TelemetrySnapshot } from "../types/telemetry";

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
const TrafficCard: React.FC<{ snapshot: TelemetrySnapshot | null; isDirect: boolean; live: SubscriptionLive | null }> = ({ snapshot, isDirect, live }) => {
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
          <TrafficChart data={data} height={chartHeight} />
        ) : (
          <div className="flex h-full items-center justify-center text-[12px] text-zinc-500">正在等待流量数据…</div>
        )}
      </div>
    </section>
  );
};

interface LineOverviewTabProps {
  loading: boolean;
  profile?: SubscriptionProfile;
  snapshot: TelemetrySnapshot | null;
  live: SubscriptionLive | null;
  isProbing: boolean;
  onProbe: () => void;
  onImport: () => void;
  onProfiles: () => void;
}

const ConnectionPlan: React.FC<{ profile: SubscriptionProfile; engine: ReturnType<typeof useEngine> }> = ({ profile, engine }) => {
  // 断开后不订阅整份遥测。仅在相对时间的分钟边界更新预览。
  const [now, setNow] = useState(Date.now);
  const updated = Date.parse(profile.updatedAt);
  useVisibleInterval(() => setNow(Date.now()), Number.isFinite(updated) ? 60_000 - (Math.max(0, now - updated) % 60_000) : null);
  const { status } = engine;
  const capture = status.tunEnabled ? "TUN 虚拟网卡" : status.systemProxy ? "系统代理" : "仅代理端口";
  const details = [
    ["接入方式", capture],
    ["本机端口", String(status.mixedPort)],
    ["配置来源", profile.hasUrl ? "订阅链接" : "本地配置"],
    ["上次更新", formatCheckedAt(profile.updatedAt, new Date(now))?.relative ?? "—"],
  ];
  return (
    <section className="glass-card flex min-h-0 flex-1 flex-col gap-4 rounded-2xl p-5">
      <CardHeader title="连接设置" />
      <dl className="divide-y divide-hairline">
        {details.map(([label, text]) => (
          <div key={label} className="flex h-12 items-center gap-3 text-[13px]">
            <dt className="shrink-0 text-zinc-400">{label}</dt>
            <dd className="ml-auto truncate font-medium">{text}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-auto border-t border-hairline pt-4 text-[12px] leading-relaxed text-zinc-400">连接后可查看出口、实时网速与线路延迟。</p>
      {profile.lastError && (
        <div role="status" className="truncate text-[12px] text-amber-300" title={profile.lastError}>
          上次更新失败，仍使用本地副本
        </div>
      )}
    </section>
  );
};

const ProfilePreview = memo(({ profile }: { profile: SubscriptionProfile }) => (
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
));

// 遥测每次都会带回新对象。只按面板可见的标量刷新，线路目录和搜索状态仍由 LinePicker 自行订阅。
const ExitPanel = memo(ExitProfilePanel);
const NO_QUOTA: QuotaView = { used: 0, total: 0, remaining: 0, pct: 0, expireDays: null };
const OverviewLines = memo(function OverviewLines({ direct, profileName, ...quota }: { direct: boolean; profileName: string } & QuotaView) {
  return <LinePicker direct={direct} footer={quota.total > 0 ? <SubscriptionFooter profileName={profileName} quota={quota} /> : null} />;
});

export const LineOverviewTab: React.FC<LineOverviewTabProps> = ({ loading, profile, snapshot, live, isProbing, onProbe, onImport, onProfiles }) => {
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
  const shieldBadge = useMemo<ShieldBadge>(
    () => ({ label: shieldView.title, tone: shieldView.tone, detail: shieldView.detail }),
    [shieldView.title, shieldView.tone, shieldView.detail],
  );
  const busy = isProbing || exitProfile.loading;
  const handleRefresh = exitProfile.refresh;

  const placeholder = overviewPlaceholder(engine, loading, Boolean(profile), Boolean(shield?.mihomoConnected), onImport);
  if (placeholder) return placeholder;

  const details = { profile: exitProfile.profile, loading: busy, error: exitProfile.error, onRefresh: handleRefresh };
  const lines =
    !showLive && profile ? (
      <ProfilePreview profile={profile} />
    ) : (
      <section className="glass-card line-panel flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl p-4">
        <OverviewLines direct={isDirect} profileName={live?.profileName ?? ""} {...(describeQuota(live?.userInfo, Date.now()) ?? NO_QUOTA)} />
      </section>
    );
  const traffic = showLive ? <TrafficCard snapshot={snapshot} isDirect={isDirect} live={live} /> : null;
  return (
    <div className="dashboard flex min-h-0 flex-1 flex-col">
      <EngineToggleRow engine={engine} variant="hero" verifying={busy && running} onProfiles={onProfiles} />
      <div className="dashboard-grid grid min-h-0 flex-1 grid-cols-2 grid-rows-1">
        {lines}
        <div className="dashboard-stack flex min-h-0 min-w-0 flex-col">
          {!showLive && profile ? (
            <ConnectionPlan key={profile.updatedAt} profile={profile} engine={engine} />
          ) : (
            <>
              <section className="glass-card exit-panel flex min-h-0 flex-col overflow-hidden rounded-2xl">
                <ExitPanel {...details} shield={shieldBadge} />
              </section>
              {traffic}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
