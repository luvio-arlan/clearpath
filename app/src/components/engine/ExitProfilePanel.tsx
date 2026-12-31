import type React from "react";
import { Check, Copy, Globe2, RefreshCw } from "lucide-react";
import { AiBrandIcon } from "../AiBrandIcon";
import { CardHeader, IconButton, RegionMark, TONE_TEXT as TEXT } from "../ui/Primitives";
import { useTransientFlag } from "../../hooks/useTransientFlag";
import { copyText } from "../../lib/clipboard";
import { LATENCY_DOT, LATENCY_LABEL, latencyGrade } from "../../lib/latency";
import {
  buildRiskBadges,
  describeAiStatus,
  describeExitSource,
  describeIpKind,
  describeOverseasWeb,
  describePurity,
  describeSampling,
  type ToneBadge,
} from "../../lib/exitProfile";
import type { ExitAiService, ExitProfileSnapshot } from "../../types/engine";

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

/** 纯净度环：分数即弧长，颜色随档位；档位名称放在提示里，仅异常时另有文字。 */
const PurityRing: React.FC<{ score: number | null | undefined; tone: Tone; label: string; pending?: boolean }> = ({ score, tone, label, pending }) => {
  const size = 52;
  const r = size / 2 - 2;
  const c = 2 * Math.PI * r;
  const pct = score == null ? 0 : Math.max(0, Math.min(100, score)) / 100;
  return (
    <div
      role="img"
      aria-label={`纯净度 ${score ?? "--"}，${label}`}
      title={`纯净度 ${score ?? "--"} · ${label}`}
      className={`relative shrink-0 ${pending ? "animate-pulse" : ""}`}
      style={{ width: size, height: size }}
    >
      <svg aria-hidden="true" viewBox={`0 0 ${size} ${size}`} className="h-full w-full -rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--sys-track)" strokeWidth="2.5" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={RING[tone]}
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={`${c * pct} ${c}`}
          style={{ transition: "stroke-dasharray 600ms var(--ease-out)" }}
        />
      </svg>
      <span className="absolute inset-0 grid place-items-center font-mono-num text-[17px] font-medium tracking-tight text-zinc-50">{score ?? "—"}</span>
    </div>
  );
};

/** 可用时只留延迟读数；不可用或未测才出现文字。 */
const AiCell: React.FC<{ svc: ExitAiService }> = ({ svc }) => {
  const st = describeAiStatus(svc.status);
  const ok = svc.status === "clean";
  const measured = svc.latencyMs != null && Number.isFinite(svc.latencyMs) && svc.latencyMs > 0;
  const grade = latencyGrade(measured ? svc.latencyMs : null);
  const description = ok ? `${st.label} · 延迟${LATENCY_LABEL[grade]}` : st.label;
  const title = [description, svc.exitIp ? `出口 ${svc.exitIp}` : null, describeExitSource(svc.exitSource, svc.exitIp), svc.detail].filter(Boolean).join("\n");
  return (
    <div title={title} className="flex min-w-0 flex-col gap-2">
      <span className="flex min-w-0 items-center gap-2">
        <AiBrandIcon brand={svc.key} className="h-4 w-4 shrink-0" />
        <span className="truncate text-[12px] text-zinc-400">{svc.name}</span>
      </span>
      <span className="flex min-w-0 items-baseline gap-1 whitespace-nowrap leading-6">
        {ok ? (
          <>
            <span className="sr-only">{description}</span>
            <span aria-hidden className={`mr-0.5 h-1.5 w-1.5 shrink-0 self-center rounded-full ${LATENCY_DOT[grade]}`} />
            <span className="font-mono-num text-[20px] font-medium tracking-tight text-zinc-50">{measured ? svc.latencyMs : "—"}</span>
            {measured && <span className="text-[11px] text-zinc-500">ms</span>}
          </>
        ) : (
          <span className={`text-[14px] font-medium leading-5 ${TEXT[st.tone]}`}>{st.label}</span>
        )}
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
  const sampling = describeSampling(profile, loading, error);
  return (
    <CardHeader
      title="出口"
      subtitle={
        sampling && (
          <span role="status" title={error ?? undefined} className={sampling.warn ? "text-amber-300" : "sr-only"}>
            {sampling.text}
          </span>
        )
      }
      accessory={
        <IconButton
          label={profile ? "重新检测" : "检测"}
          title={["检测出口 IP、AI 可用性与纯净度", sampling?.text].filter(Boolean).join("\n")}
          onClick={onRefresh}
          busy={loading}
          icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />}
        />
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
        <div className="line-skeleton h-[56px] rounded-xl bg-fill" />
        <div className="line-skeleton h-[92px] rounded-xl bg-fill" />
      </div>
    );
  }

  if (!profile || (!profile.overseas && !profile.direct)) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <div className="flex min-h-[200px] flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-fill text-zinc-400">
            <Globe2 className="h-5 w-5" />
          </span>
          <div className="text-[13.5px] font-medium text-zinc-200">还没有检测结果</div>
          <div className="text-[12px] text-zinc-500">{error || "点右上角开始检测"}</div>
        </div>
      </div>
    );
  }

  const overseas = profile.overseas;
  const purity = describePurity(overseas?.purityScore, overseas?.purityLevel);
  const web = describeOverseasWeb(profile);
  const google = profile.webChecks.find((w) => w.key === "google");
  const github = profile.webChecks.find((w) => w.key === "github");
  const direct = profile.direct;
  const aiIp = profile.aiExit?.ip ?? overseas?.ip;
  const ms = (v: number | null | undefined) => (v != null ? ` · ${v}ms` : "");
  const webChecks = [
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

  const kind = describeIpKind(overseas);
  const aiExit = profile.aiExit;
  const ownAiExit = aiExit && aiExit.ip !== overseas?.ip ? aiExit : null;
  // 正常结论不占版面，只把需要处理的列出来；完整结果在提示里。
  const v6 = shield && shield.tone !== "zinc" ? null : profile;
  const checks: ToneBadge[] = [
    ...(shield ? [{ label: shield.label, tone: shield.tone, title: shield.detail }] : []),
    ...(overseas ? [kind, purity, ...buildRiskBadges(overseas, v6?.ipv6Leak ?? null, v6?.ipv6Status, profile.ipv6Summary)] : []),
    ...(ownAiExit
      ? [describeIpKind(ownAiExit), describePurity(ownAiExit.purityScore, ownAiExit.purityLevel)].map((b) => ({ ...b, label: `AI 出口 ${b.label}` }))
      : []),
    ...profile.aiServices
      .filter((svc) => svc.exitIp && aiIp && svc.exitIp !== aiIp)
      .map((svc): ToneBadge => ({ label: `${svc.name} 走其他出口`, tone: "amber", title: `经 ${svc.exitIp}` })),
    ...webChecks.map((c) => ({ label: `${c.name} ${c.status.label}`, tone: c.status.tone, title: c.title })),
  ];
  const alerts = checks.filter((b) => b.tone === "amber" || b.tone === "rose");
  const report = [overseas?.regionLabel, overseas?.asn, overseas?.org, ...checks.map((b) => b.label)].filter(Boolean).join("\n");

  return (
    <>
      {header}
      <div className="exit-content relative flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="flex shrink-0 items-center gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5" title={report}>
            {overseas ? (
              <CopyIp
                ip={overseas.ip}
                title="当前出口 IP"
                iconCls="h-3.5 w-3.5"
                className="exit-ip font-mono-num font-medium leading-tight tracking-tight text-zinc-50"
              />
            ) : (
              <span className="truncate text-[18px] font-medium text-zinc-300">出口暂不可达</span>
            )}
            {overseas && (
              <span className="truncate text-[12px] text-zinc-400">
                {[overseas.regionLabel, overseas.purityLevel !== "pending" && kind.label].filter(Boolean).join(" · ")}
              </span>
            )}
          </div>
          {overseas && <PurityRing score={overseas.purityScore} tone={purity.tone} label={purity.label} pending={profile.partial} />}
        </div>

        {alerts.length > 0 && (
          <div className="flex shrink-0 flex-wrap gap-1.5">
            {alerts.map((b) => (
              <Pill key={b.label} badge={b} title={b.title} />
            ))}
          </div>
        )}

        <div className="exit-ai flex shrink-0 flex-col border-t border-hairline">
          {ownAiExit && (
            <div className="flex min-w-0 items-center gap-2 text-[12px] text-zinc-400">
              <span className="mr-auto shrink-0">AI 出口</span>
              <RegionMark cc={ownAiExit.countryCode} flag={ownAiExit.flag} />
              <CopyIp ip={ownAiExit.ip} title="AI 服务看到的出口 IP" className="font-mono-num text-[12.5px] text-zinc-200" />
            </div>
          )}
          {profile.aiServices.length ? (
            <div className="grid grid-cols-3 gap-4">
              {profile.aiServices.map((svc) => (
                <AiCell key={svc.key} svc={svc} />
              ))}
            </div>
          ) : (
            <div className="text-[12px] text-zinc-400">{loading ? "正在检测 AI 服务…" : "暂无 AI 检测结果"}</div>
          )}
        </div>
      </div>
    </>
  );
};
