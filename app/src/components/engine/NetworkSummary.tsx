import type React from "react";
import { Globe2, Network, RefreshCw, ShieldCheck } from "lucide-react";
import type { ExitProfileSnapshot } from "../../types/engine";
import { CardHeader, PillButton, RegionMark, TONE_TEXT, type Tone } from "../ui/Primitives";
import { describeSampling, summarizeWeb } from "../../lib/exitProfile";
import { describeIpv6State } from "../../lib/leak";

interface Props {
  profile: ExitProfileSnapshot | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  direct?: boolean;
}

const Row: React.FC<{ icon: React.ReactNode; title: string; children: React.ReactNode; tone?: Tone }> = ({ icon, title, children, tone }) => (
  <div className="flex h-12 min-w-0 items-center gap-2.5 text-[13px] text-zinc-400">
    {icon}
    <span className="shrink-0">{title}</span>
    <span className={`ml-auto flex min-w-0 items-center gap-2 font-medium ${tone ? TONE_TEXT[tone] : "text-zinc-100"}`}>{children}</span>
  </div>
);

export const NetworkSummary: React.FC<Props> = ({ profile, loading, error, onRefresh, direct }) => {
  const exit = profile?.overseas;
  const web = summarizeWeb(profile?.webChecks ?? []);
  const sampling = describeSampling(profile, loading, error);
  const waiting = loading && !profile ? "检测中" : "未检测";
  const v6 = describeIpv6State({
    applicable: !direct,
    checking: loading && !profile,
    hasProfile: Boolean(profile),
    ipv6Leak: profile?.ipv6Leak,
    ipv6Status: profile?.ipv6Status,
    ipv6Summary: profile?.ipv6Summary,
  });
  return (
    <section aria-label="网络检测" className="glass-card network-summary flex shrink-0 flex-col gap-2 rounded-2xl px-5 py-4">
      <CardHeader
        title="网络检测"
        subtitle={
          sampling && (
            <span role="status" title={error ?? undefined} className={sampling.warn ? "text-amber-300" : undefined}>
              {sampling.text}
            </span>
          )
        }
        accessory={
          <PillButton busy={loading} disabled={loading} onClick={onRefresh} icon={<RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />}>
            {loading ? "检测中" : profile ? "重新检测" : "检测"}
          </PillButton>
        }
      />
      {error && !profile && (
        <div role="status" title={error} className="truncate text-[12px] text-amber-300">
          {error}
        </div>
      )}
      <div className="divide-y divide-hairline">
        <Row icon={<Globe2 size={16} />} title="出口地区">
          {exit && <RegionMark cc={exit.countryCode} flag={exit.flag} />}
          <span className="truncate">{exit?.regionLabel || (profile ? "暂未识别" : waiting)}</span>
        </Row>
        <Row icon={<Network size={16} />} title="网站连通性" tone={web.tone}>
          <span className="truncate" title={profile?.webChecks.map((check) => `${check.name} · ${check.ok ? "可达" : "未连通"}`).join("\n")}>
            {profile ? web.label : waiting}
          </span>
        </Row>
        <Row icon={<ShieldCheck size={16} />} title="IPv6 泄露" tone={v6.tone}>
          <span title={profile?.ipv6Summary ?? undefined}>{v6.shortLabel}</span>
        </Row>
      </div>
    </section>
  );
};
