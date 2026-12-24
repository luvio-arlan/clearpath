import type React from "react";
import { Check, Copy, Globe2, RefreshCw } from "lucide-react";
import { AiBrandIcon } from "../AiBrandIcon";
import { CardHeader, PillButton, RegionMark, TONE_TEXT as TEXT } from "../ui/Primitives";
import { LATENCY_DOT, latencyGrade } from "../../lib/latency";
import { useTransientFlag } from "../../hooks/useTransientFlag";
import { copyText } from "../../lib/clipboard";
import {
  buildRiskBadges,
  describeAiStatus,
  describeExitSource,
  describeIpKind,
  describeOverseasWeb,
  describePurity,
  describeSampling,
  summarizeAi,
  type ToneBadge,
} from "../../lib/exitProfile";
import type { ExitAiService, ExitIpDetail, ExitProfileSnapshot } from "../../types/engine";

type Tone = ToneBadge["tone"];

export interface ShieldBadge extends ToneBadge {
  detail: string;
}

const PILL: Record<Tone, string> = {
  emerald: "bg-emerald-500/12 text-emerald-300",
  sky: "bg-sky-500/12 text-sky-300",
  amber: "bg-amber-500/12 text-amber-300",
  rose: "bg-rose-500/12 text-rose-300",
  zinc: "bg-fill text-zinc-400",
};

const RING: Record<Tone, string> = {
  emerald: "var(--color-emerald-400)",
  sky: "var(--color-sky-400)",
  amber: "var(--color-amber-400)",
  rose: "var(--color-rose-400)",
  zinc: "var(--color-zinc-500)",
};

export const Pill: React.FC<{ badge: ToneBadge; title?: string }> = ({ badge, title }) => (
  <span title={title} className={`inline-flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium ${PILL[badge.tone]}`}>
    {badge.label}
  </span>
);

const CopyIp: React.FC<{ ip: string; title: string; className: string; iconCls?: string }> = ({ ip, title, className, iconCls = "h-3 w-3" }) => {
  const [copied, flash] = useTransientFlag(1500, ip);
  return (
    <button
      type="button"
      title={`${title} · ${ip} · 点击复制`}
      onClick={() => void copyText(ip).then((ok) => ok && flash())}
      className={`group inline-flex min-w-0 items-center gap-1.5 text-left transition-opacity hover:opacity-85 ${className}`}
    >
      <span className="truncate">{ip}</span>
      {copied ? (
        <Check className={`${iconCls} shrink-0 text-emerald-400`} />
      ) : (
        <Copy className={`${iconCls} shrink-0 text-zinc-500 opacity-0 transition-opacity group-hover:opacity-100`} />
      )}
    </button>
  );
};

/** 纯净度环：分数即弧长，颜色随档位。 */
const PurityRing: React.FC<{ score: number | null | undefined; tone: Tone; label: string; pending?: boolean; size?: number }> = ({
  score,
  tone,
  label,
  pending,
  size = 54,
}) => {
  const r = size / 2 - 4;
  const c = 2 * Math.PI * r;
  const pct = score == null ? 0 : Math.max(0, Math.min(100, score)) / 100;
  return (
    <div className="flex shrink-0 flex-col items-center gap-1" title={`纯净度 ${score ?? "--"} · ${label}`}>
      <div className={`relative ${pending ? "animate-pulse" : ""}`} style={{ width: size, height: size }}>
        <svg aria-hidden="true" viewBox={`0 0 ${size} ${size}`} className="h-full w-full -rotate-90">
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--sys-track)" strokeWidth="4" />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={RING[tone]}
            strokeWidth="4"
            strokeLinecap="round"
            strokeDasharray={`${c * pct} ${c}`}
            style={{ transition: "stroke-dasharray 600ms var(--ease-out)" }}
          />
        </svg>
        <span className={`absolute inset-0 flex flex-col items-center justify-center font-mono-num leading-tight ${TEXT[tone]}`}>
          <span className="text-[16px] font-semibold">{score ?? "—"}</span>
          <span className="whitespace-nowrap text-[11px] font-medium">{label}</span>
        </span>
      </div>
    </div>
  );
};

const AiRow: React.FC<{ svc: ExitAiService; expectIp: string | null | undefined }> = ({ svc, expectIp }) => {
  const st = describeAiStatus(svc.status);
  const differs = Boolean(svc.exitIp && expectIp && svc.exitIp !== expectIp);
  const title = [svc.exitIp ? `出口 ${svc.exitIp}` : null, describeExitSource(svc.exitSource, svc.exitIp), svc.detail].filter(Boolean).join("\n");
  return (
    <div title={title} className="exit-service flex flex-1 items-center gap-3 px-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] bg-control">
        <AiBrandIcon brand={svc.key} className="h-[21px] w-[21px]" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[14px] font-semibold text-zinc-50">{svc.name}</span>
        {differs && (
          <span className="truncate font-mono-num text-[12px] text-amber-300" title="与 AI 出口不同">
            经 {svc.exitIp}
          </span>
        )}
      </span>
      <Pill badge={st} />
      <span className="flex w-[76px] shrink-0 items-baseline justify-end gap-0.5 font-mono-num">
        <span className={`mr-1 h-1.5 w-1.5 shrink-0 self-center rounded-full ${LATENCY_DOT[latencyGrade(svc.latencyMs)]}`} />
        <span className="text-[16px] font-semibold text-zinc-100">{svc.latencyMs != null && svc.latencyMs > 0 ? svc.latencyMs : "--"}</span>
        <span className="text-[11.5px] text-zinc-500">ms</span>
      </span>
    </div>
  );
};

const WebCell: React.FC<{ name: string; status: ToneBadge; title?: string }> = ({ name, status, title }) => (
  <div title={title} className="exit-web flex min-w-0 items-center gap-1.5 rounded-xl bg-fill">
    <span className="min-w-0 flex-1 truncate text-[12.5px] text-zinc-300">{name}</span>
    <span className={`shrink-0 whitespace-nowrap text-[12.5px] font-semibold ${TEXT[status.tone]}`}>{status.label}</span>
  </div>
);

const AiExitStrip: React.FC<{ exit: ExitIpDetail; pending: boolean }> = ({ exit, pending }) => {
  const purity = describePurity(exit.purityScore, exit.purityLevel);
  const kind = describeIpKind(exit);
  return (
    <div title={[exit.regionLabel, exit.asn, exit.org, kind.label].filter(Boolean).join(" · ")} className="exit-strip flex shrink-0 items-center gap-2.5 px-3">
      <span className="shrink-0 text-[12px] text-zinc-400">AI 出口</span>
      <RegionMark cc={exit.countryCode} flag={exit.flag} />
      <CopyIp ip={exit.ip} title="AI 服务看到的出口 IP" className="mr-auto font-mono-num text-[13.5px] font-semibold text-zinc-50" />
      <div className="hidden min-[1060px]:contents">
        <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-400">{exit.city ?? ""}</span>
        <Pill badge={kind} />
      </div>
      <span
        title={`纯净度 · ${purity.label}`}
        className={`w-7 shrink-0 text-right font-mono-num text-[14px] font-semibold ${TEXT[purity.tone]} ${pending ? "animate-pulse" : ""}`}
      >
        {exit.purityScore ?? "--"}
      </span>
    </div>
  );
};

interface ExitProfilePanelProps {
  profile: ExitProfileSnapshot | null;
  loading: boolean;
  error: string | null;
  shield?: ShieldBadge | null;
  onRefresh: () => void;
}

const ExitHeader: React.FC<Omit<ExitProfilePanelProps, "shield">> = ({ profile, loading, error, onRefresh }) => {
  const ai = profile?.aiServices.length ? summarizeAi(profile.aiServices) : null;
  const sampling = describeSampling(profile, loading, error);
  return (
    <CardHeader
      title={
        <span className="flex min-w-0 items-center gap-2.5">
          <span className="shrink-0">出口与 AI 检测</span>
          {ai && (
            <span className={`truncate text-[11.5px] font-medium ${TEXT[ai.tone]}`} data-tip-overflow="">
              {ai.label}
            </span>
          )}
        </span>
      }
      subtitle={
        sampling && (
          <span role="status" title={error ?? undefined} className={sampling.warn ? "text-amber-300" : undefined}>
            {sampling.text}
          </span>
        )
      }
      accessory={
        <PillButton
          onClick={onRefresh}
          disabled={loading}
          busy={loading}
          title={profile ? "重新检测出口 IP、AI 可用性与纯净度" : "检测出口 IP、AI 可用性与纯净度"}
          icon={<RefreshCw className={`h-3.5 w-3.5 text-zinc-400 ${loading ? "animate-spin" : ""}`} />}
        >
          {loading ? "检测中" : profile ? "重新检测" : "检测"}
        </PillButton>
      }
    />
  );
};

export const ExitProfilePanel: React.FC<ExitProfilePanelProps> = ({ profile, loading, error, shield, onRefresh }) => {
  const header = <ExitHeader profile={profile} loading={loading} error={error} onRefresh={onRefresh} />;

  if (!profile && loading) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        {header}
        <div className="line-skeleton h-[88px] rounded-xl bg-fill" />
        <div className="line-skeleton min-h-[176px] flex-1 rounded-xl bg-fill" />
        <div className="line-skeleton h-10 rounded-xl bg-fill" />
      </div>
    );
  }

  if (!profile || (!profile.overseas && !profile.direct)) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-fill text-zinc-400">
            <Globe2 className="h-5 w-5" />
          </span>
          <div className="text-[13.5px] font-medium text-zinc-200">还没有检测结果</div>
          <div className="text-[12px] text-zinc-500">{error || "点右上角检测出口 IP 与 AI 可用性"}</div>
        </div>
      </div>
    );
  }

  const overseas = profile.overseas;
  const purity = describePurity(overseas?.purityScore, overseas?.purityLevel);
  const showShield = Boolean(shield && shield.tone !== "zinc");
  const riskV6 = showShield ? null : profile;
  const badges = overseas ? [describeIpKind(overseas), ...buildRiskBadges(overseas, riskV6?.ipv6Leak ?? null, riskV6?.ipv6Status, profile.ipv6Summary)] : [];
  const web = describeOverseasWeb(profile);
  const google = profile.webChecks.find((w) => w.key === "google");
  const github = profile.webChecks.find((w) => w.key === "github");
  const direct = profile.direct;
  const aiIp = profile.aiExit?.ip ?? overseas?.ip;
  const where = overseas ? [overseas.regionLabel, overseas.org].filter(Boolean).join(" · ") : "当前可能为直连或离线";

  const ms = (v: number | null | undefined) => (v != null ? ` · ${v}ms` : "");
  const webCells = [
    {
      name: "Google",
      status: {
        label: profile.googleRegion ? `${profile.googleRegion} 区` : !google ? "未测" : google.ok ? "可达" : "未连通",
        tone: profile.googleRegion || google?.ok ? web.tone : google ? "rose" : "zinc",
      } as ToneBadge,
      title: `${google?.detail ?? "Google"}${ms(google?.latencyMs)}`,
    },
    {
      name: "GitHub",
      status: { label: !github ? "未测" : github.ok ? "可达" : "未连通", tone: !github ? "zinc" : github.ok ? "emerald" : "rose" } as ToneBadge,
      title: `${github?.detail ?? "GitHub"}${ms(github?.latencyMs)}`,
    },
    {
      name: "国内",
      status: (direct
        ? { label: direct.isDirect ? "直连" : "经代理", tone: direct.isDirect ? "emerald" : "amber" }
        : { label: "未测", tone: "zinc" }) as ToneBadge,
      title: direct ? `${[direct.ip, direct.location].filter(Boolean).join(" · ")}${ms(direct.latencyMs)}` : undefined,
    },
  ];

  return (
    <>
      {header}
      <div className="exit-content flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="flex shrink-0 flex-col gap-2">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex min-w-0 items-center gap-2.5">
                <RegionMark cc={overseas?.countryCode} flag={overseas?.flag} size="md" />
                {overseas ? (
                  <CopyIp
                    ip={overseas.ip}
                    title="当前出口 IP"
                    iconCls="h-3.5 w-3.5"
                    className="font-mono-num text-[21px] font-semibold tracking-tight text-zinc-50"
                  />
                ) : (
                  <span className="truncate text-[16px] font-semibold text-zinc-300">海外出口暂不可达</span>
                )}
              </div>
              <div
                className="truncate text-[12.5px] text-zinc-400"
                title={overseas ? [overseas.regionLabel, overseas.asn, overseas.org].filter(Boolean).join(" · ") : undefined}
              >
                {where}
              </div>
            </div>
            {overseas && <PurityRing score={overseas.purityScore} tone={purity.tone} label={purity.label} pending={profile.partial} />}
          </div>
          {(badges.length > 0 || showShield) && (
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {showShield && shield && <Pill badge={shield} title={shield.detail} />}
              {badges.map((b) => (
                <Pill key={b.label} badge={b} title={b.title} />
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-auto flex-col divide-y divide-hairline rounded-xl bg-fill">
          {profile.aiExit && <AiExitStrip exit={profile.aiExit} pending={profile.partial} />}
          {profile.aiServices.map((svc) => (
            <AiRow key={svc.key} svc={svc} expectIp={aiIp} />
          ))}
          {!profile.aiServices.length && (
            <div className="grid min-h-10 flex-1 place-items-center text-[12px] text-zinc-400">{loading ? "正在检测 AI 服务…" : "暂无 AI 检测结果"}</div>
          )}
        </div>

        <div className="grid shrink-0 grid-cols-3 gap-2">
          {webCells.map((c) => (
            <WebCell key={c.name} {...c} />
          ))}
        </div>
      </div>
    </>
  );
};
