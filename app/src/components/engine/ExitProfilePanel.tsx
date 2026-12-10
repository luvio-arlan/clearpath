import React from "react";
import { Check, Copy, Globe2, RefreshCw } from "lucide-react";
import { AiBrandIcon } from "../AiBrandIcon";
import { CardHeader, PillButton, RegionMark, StatusDot, TONE_TEXT as TEXT } from "../ui/Primitives";
import { useTransientFlag } from "../../hooks/useTransientFlag";
import { copyText } from "../../lib/clipboard";
import {
  aiLatencyTone,
  buildRiskBadges,
  describeAiStatus,
  describeExitSource,
  describeIpKind,
  describeOverseasWeb,
  describePurity,
  summarizeAi,
  type ToneBadge,
} from "../../lib/exitProfile";
import type { ExitAiService, ExitIpDetail, ExitProfileSnapshot } from "../../types/engine";

type Tone = ToneBadge["tone"];

const formatClock = (ms: number) => new Date(ms).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });

const PILL: Record<Tone, string> = {
  emerald: "bg-emerald-500/12 text-emerald-300",
  sky: "bg-sky-500/12 text-sky-300",
  amber: "bg-amber-500/12 text-amber-300",
  rose: "bg-rose-500/12 text-rose-300",
  zinc: "bg-fill text-zinc-400",
};

const Pill: React.FC<{ badge: ToneBadge }> = ({ badge }) => (
  <span className={`inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-[6px] px-1.5 text-[11px] font-medium ${PILL[badge.tone]}`}>
    {badge.label}
  </span>
);

const CopyIp: React.FC<{ ip: string; title: string; className: string; iconCls?: string }> = ({ ip, title, className, iconCls = "h-3 w-3" }) => {
  const [copied, flash] = useTransientFlag(1500, ip);
  return (
    <button
      type="button"
      title={`${title} · 点击复制`}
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

const AiRow: React.FC<{ svc: ExitAiService; fallbackCc: string | null | undefined }> = ({ svc, fallbackCc }) => {
  const st = describeAiStatus(svc.status);
  const cc = svc.region ?? (svc.status === "clean" ? fallbackCc : null);
  const latTone = aiLatencyTone(svc.latencyMs);
  return (
    <div title={svc.detail} className="grid h-10 grid-cols-[20px_minmax(0,1fr)_auto_44px] items-center gap-3">
      <AiBrandIcon brand={svc.key} className="h-[18px] w-[18px]" />
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate text-[12.5px] font-medium text-zinc-100">{svc.name}</span>
        <span className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[11.5px] ${TEXT[st.tone]}`}>
          <StatusDot tone={st.tone} />
          {st.label}
        </span>
      </span>
      <span className="flex min-w-0 items-center justify-end gap-2">
        {cc && <RegionMark cc={cc} />}
        {svc.exitIp ? (
          <CopyIp ip={svc.exitIp} title={describeExitSource(svc.exitSource, svc.exitIp)} className="font-mono-num text-[12px] text-zinc-300" />
        ) : (
          <span className="font-mono-num text-[12px] text-zinc-500">—</span>
        )}
      </span>
      <span className={`text-right font-mono-num text-[12px] ${latTone === "emerald" ? "text-zinc-300" : TEXT[latTone]}`}>
        {svc.latencyMs != null ? `${svc.latencyMs}ms` : "--"}
      </span>
    </div>
  );
};

const AiExitCard: React.FC<{ exit: ExitIpDetail; pending: boolean }> = ({ exit, pending }) => {
  const purity = describePurity(exit.purityScore, exit.purityLevel);
  const kind = describeIpKind(exit);
  return (
    <div className="mt-1 flex h-[52px] items-center gap-3 rounded-[12px] bg-fill px-3">
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-[11px] text-zinc-500">AI 真实出口</span>
          <RegionMark cc={exit.countryCode} flag={exit.flag} />
          <CopyIp ip={exit.ip} title="AI 服务看到的出口 IP" className="font-mono-num text-[13px] font-semibold text-zinc-50" />
        </div>
        <div className="mt-0.5 truncate text-[11px] text-zinc-400">
          {[exit.regionLabel, exit.asn, exit.org].filter(Boolean).join(" · ") || "归属查询中"}
        </div>
      </div>
      <Pill badge={kind} />
      <div className="w-[52px] shrink-0 text-right">
        <div className={`font-mono-num text-[17px] font-semibold leading-none ${TEXT[purity.tone]} ${pending ? "animate-pulse" : ""}`}>
          {exit.purityScore ?? "--"}
        </div>
        <div className="mt-1 text-[11px] text-zinc-500">纯净度</div>
      </div>
    </div>
  );
};

const WebCell: React.FC<{ label: string; value: string; tone: Tone; ms: number | null | undefined; title?: string }> = ({ label, value, tone, ms, title }) => (
  <div title={title} className="min-w-0 rounded-[12px] bg-fill px-3 py-2.5">
    <div className="flex h-4 items-center justify-between gap-2 text-[11px] text-zinc-500">
      <span className="truncate">{label}</span>
      <StatusDot tone={tone} />
    </div>
    <div className="mt-1 flex h-[18px] items-center justify-between gap-2">
      <span className={`truncate text-[12.5px] font-medium ${tone === "zinc" ? "text-zinc-400" : "text-zinc-100"}`}>{value}</span>
      <span className="shrink-0 font-mono-num text-[11px] text-zinc-500">{ms != null ? `${ms}ms` : "--"}</span>
    </div>
  </div>
);

interface ExitProfilePanelProps {
  profile: ExitProfileSnapshot | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}

export const ExitProfilePanel: React.FC<ExitProfilePanelProps> = ({ profile, loading, error, onRefresh }) => {
  const header = (
    <CardHeader
      title="出口与 AI 检测"
      subtitle={
        !profile ? "出口 IP、AI 可用性与防泄露" : profile.partial ? "正在补全 IP 信誉…" : `检测于 ${formatClock(profile.checkedAtMs)}`
      }
      accessory={
        <PillButton
          onClick={onRefresh}
          disabled={loading}
          busy={loading}
          title="重新检测出口 IP、AI 可用性、纯净度与防泄露"
          icon={<RefreshCw className={`h-3.5 w-3.5 text-zinc-400 ${loading ? "animate-spin" : ""}`} />}
        >
          {loading ? "检测中" : "重新检测"}
        </PillButton>
      }
    />
  );

  if (!profile && loading) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        {header}
        <div className="line-skeleton h-[74px] rounded-xl bg-fill" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="line-skeleton h-8 rounded-xl bg-fill" style={{ animationDelay: `${i * 80}ms` }} />
        ))}
        <div className="line-skeleton h-[52px] rounded-xl bg-fill" />
      </div>
    );
  }

  if (!profile || (!profile.overseas && !profile.direct)) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-fill text-zinc-400">
            <Globe2 className="h-5 w-5" />
          </span>
          <div className="text-[13px] font-medium text-zinc-200">还没有检测结果</div>
          <div className="text-[12px] text-zinc-500">{error || "点「重新检测」查看出口 IP 与 AI 是否可用"}</div>
        </div>
      </div>
    );
  }

  const overseas = profile.overseas;
  const purity = describePurity(overseas?.purityScore, overseas?.purityLevel);
  const badges = overseas ? [describeIpKind(overseas), ...buildRiskBadges(overseas, profile.ipv6Leak)] : [];
  const ai = summarizeAi(profile.aiServices);
  const web = describeOverseasWeb(profile);
  const google = profile.webChecks.find((w) => w.key === "google");
  const github = profile.webChecks.find((w) => w.key === "github");
  const direct = profile.direct;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {header}

      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-[11px] text-zinc-500">当前出口 IP</div>
          <div className="mt-1 flex min-w-0 items-center gap-2">
            <RegionMark cc={overseas?.countryCode} flag={overseas?.flag} size="md" />
            {overseas ? (
              <CopyIp
                ip={overseas.ip}
                title="出口 IP"
                iconCls="h-3.5 w-3.5"
                className="font-mono-num text-[20px] font-semibold tracking-tight text-zinc-50"
              />
            ) : (
              <span className="text-[15px] font-semibold text-zinc-300">海外出口暂不可达</span>
            )}
          </div>
          <div className="mt-1 truncate text-[12px] text-zinc-400">
            {overseas ? [overseas.regionLabel, overseas.asn, overseas.org].filter(Boolean).join(" · ") : "当前可能为直连或离线"}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[11px] text-zinc-500">纯净度</div>
          <div className={`mt-0.5 font-mono-num text-[28px] font-semibold leading-none ${TEXT[purity.tone]} ${profile.partial ? "animate-pulse" : ""}`}>
            {overseas?.purityScore ?? "--"}
          </div>
          <div className="mt-1.5 flex justify-end">
            <Pill badge={purity} />
          </div>
        </div>
      </div>

      {badges.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {badges.map((b) => (
            <Pill key={b.label} badge={b} />
          ))}
        </div>
      )}

      <div className="h-px shrink-0 bg-hairline" />

      <div>
        <div className="flex h-6 items-center justify-between gap-2">
          <span className="truncate text-[11.5px] font-medium text-zinc-500">
            {profile.aiExit ? "AI 服务 · 走独立分流出口" : overseas ? "AI 服务 · 与当前出口一致" : "AI 服务 · 实测出口"}
          </span>
          <Pill badge={ai} />
        </div>
        {profile.aiExit && <AiExitCard exit={profile.aiExit} pending={profile.partial} />}
        {profile.aiServices.map((svc) => (
          <AiRow key={svc.key} svc={svc} fallbackCc={overseas?.countryCode} />
        ))}
      </div>

      <div className="mt-auto grid grid-cols-3 gap-2">
        <WebCell
          label="Google"
          value={profile.googleRegion ? `${profile.googleRegion} 区` : google?.ok ? "可达" : "不可达"}
          tone={web.tone}
          ms={google?.latencyMs}
          title={google?.detail}
        />
        <WebCell label="GitHub" value={github?.ok ? "连通" : "超时"} tone={github?.ok ? "emerald" : "rose"} ms={github?.latencyMs} title={github?.detail} />
        <WebCell
          label="国内网站"
          value={direct ? (direct.isDirect ? "直连" : "经代理") : "未测"}
          tone={direct ? (direct.isDirect ? "emerald" : "amber") : "zinc"}
          ms={direct?.latencyMs}
          title={direct?.location}
        />
      </div>
    </div>
  );
};
