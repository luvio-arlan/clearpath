import { overviewPlaceholder } from "../components/profiles/FirstSubscription";
import type React from "react";
import { lazy, memo, Suspense, useState } from "react";
import { useVisibleInterval } from "../hooks/useVisibleInterval";
import { Rss } from "lucide-react";
import { CardHeader, RegionMark } from "../components/ui/Primitives";
import { cleanLabel } from "../lib/display";
import { EngineToggleRow } from "../components/engine/EngineToggleRow";
import { useEngine } from "../hooks/useEngine";
import { useExitProfile } from "../hooks/useExitProfile";
import { normalizeMode } from "../lib/engine";
import { relativeAge } from "../lib/format";
import type { SubscriptionLive, SubscriptionProfile } from "../types/subscription";
import type { TelemetrySnapshot } from "../types/telemetry";

const LivePanels = lazy(() => import("./LivePanels").then((m) => ({ default: m.LivePanels })));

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

function UpdatedAt({ iso }: { iso: string }) {
  const [now, setNow] = useState(Date.now);
  const age = relativeAge(now - Date.parse(iso));
  useVisibleInterval(() => setNow(Date.now()), age.next);
  return age.text;
}

const ConnectionPlan: React.FC<{ profile: SubscriptionProfile; engine: ReturnType<typeof useEngine> }> = ({ profile, engine }) => {
  const { status } = engine;
  const capture = status.tunEnabled ? "TUN 虚拟网卡" : status.systemProxy ? "系统代理" : "仅代理端口";
  const details: [string, React.ReactNode][] = [
    ["接入方式", capture],
    ["本机端口", String(status.mixedPort)],
    ["配置来源", profile.hasUrl ? "订阅链接" : "本地配置"],
    ["上次更新", <UpdatedAt key={profile.updatedAt} iso={profile.updatedAt} />],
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

export const LineOverviewTab: React.FC<LineOverviewTabProps> = ({ loading, profile, snapshot, live, isProbing, onProbe, onImport, onProfiles }) => {
  const engine = useEngine(onProbe);
  const mode = normalizeMode(engine.status.mode);
  const running = engine.status.phase === "running";
  const showLive = running || (engine.status.phase === "unsupported" && !!snapshot?.localShield.mihomoConnected);
  const exitProfile = useExitProfile(
    engine.ready && showLive ? `${engine.status.phase}|${mode}|${engine.status.profileId ?? ""}|${live?.proxyName ?? ""}` : null,
  );
  const busy = isProbing || exitProfile.loading;

  const placeholder = overviewPlaceholder(engine, loading, Boolean(profile), Boolean(snapshot?.localShield.mihomoConnected), onImport);
  if (placeholder) return placeholder;

  // 连接准备期间只加载实况代码，保留开关和预览，不提前启动线路测速或流量订阅。
  const preview = !showLive && profile;
  const preparing = !!engine.pending || engine.status.phase === "starting" || engine.status.phase === "recovering";
  return (
    <div className="dashboard flex min-h-0 flex-1 flex-col">
      <EngineToggleRow engine={engine} variant="hero" verifying={busy && running} onProfiles={onProfiles} />
      <div className="dashboard-grid grid min-h-0 flex-1 grid-cols-2 grid-rows-1">
        {preview && (
          <>
            <ProfilePreview profile={profile} />
            <div className="dashboard-stack flex min-h-0 min-w-0 flex-col">
              <ConnectionPlan profile={profile} engine={engine} />
            </div>
          </>
        )}
        {(!preview || preparing) && (
          <Suspense
            fallback={
              preview ? null : (
                <div role="status" className="page-loading">
                  正在加载…
                </div>
              )
            }
          >
            <LivePanels
              status={engine.status}
              snapshot={snapshot}
              live={live}
              isDirect={running && mode === "direct"}
              showLive={showLive}
              preparing={!!preview}
              busy={busy}
              exitProfile={exitProfile}
            />
          </Suspense>
        )}
      </div>
    </div>
  );
};
