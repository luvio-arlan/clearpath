import React from "react";
import { Check, Copy, Globe2, Home, RefreshCw, Sparkles } from "lucide-react";
import { AiBrandIcon } from "../AiBrandIcon";
import { useTransientFlag } from "../../hooks/useTransientFlag";
import { copyText } from "../../lib/clipboard";
import {
  buildRiskBadges,
  describeAiStatus,
  describeIpKind,
  describeOverseasWeb,
  describePurity,
  type ToneBadge,
} from "../../lib/exitProfile";
import type { ExitProfileSnapshot } from "../../types/engine";

const PILL_CLS: Record<ToneBadge["tone"], string> = {
  emerald: "bg-emerald-500/14 text-emerald-300",
  sky: "bg-sky-500/14 text-sky-300",
  amber: "bg-amber-500/15 text-amber-300",
  rose: "bg-rose-500/14 text-rose-300",
  zinc: "bg-fill text-zinc-400",
};

const DOT_CLS: Record<ToneBadge["tone"], string> = {
  emerald: "bg-emerald-400",
  sky: "bg-sky-400",
  amber: "bg-amber-400",
  rose: "bg-rose-400",
  zinc: "bg-zinc-400",
};

const TEXT_CLS: Record<ToneBadge["tone"], string> = {
  emerald: "text-emerald-300",
  sky: "text-sky-300",
  amber: "text-amber-300",
  rose: "text-rose-300",
  zinc: "text-zinc-400",
};

const SCORE_CLS: Record<ToneBadge["tone"], string> = {
  emerald: "text-emerald-400",
  sky: "text-sky-400",
  amber: "text-amber-400",
  rose: "text-rose-400",
  zinc: "text-zinc-400",
};

interface ExitProfilePanelProps {
  profile: ExitProfileSnapshot | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}

export const ExitProfilePanel: React.FC<ExitProfilePanelProps> = ({
  profile,
  loading,
  error,
  onRefresh,
}) => {
  const [copiedIp, flashCopiedIp] = useTransientFlag(1600);

  if (!profile && loading) {
    return (
      <div className="flex flex-1 flex-col gap-2.5 pt-1">
        <div className="line-skeleton h-[98px] rounded-xl bg-fill" />
        <div className="grid grid-cols-3 gap-2">
          {[0, 1, 2].map((i) => (
            <div key={i} className="line-skeleton h-[60px] rounded-xl bg-fill" style={{ animationDelay: `${i * 80}ms` }} />
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="line-skeleton h-[54px] rounded-xl bg-fill" />
          <div className="line-skeleton h-[54px] rounded-xl bg-fill" />
        </div>
      </div>
    );
  }

  if (!profile || (!profile.overseas && !profile.direct)) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-4 text-center">
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-fill text-zinc-400">
          <Globe2 className="h-5 w-5" />
        </span>
        <div className="text-[13px] font-medium text-zinc-200">暂未获取出口画像</div>
        <div className="text-[11.5px] text-zinc-500">{error || "点击右上角刷新探测当前出口 IP、AI 分流与纯净度"}</div>
        <button
          type="button"
          onClick={onRefresh}
          className="lg-glass-pill mt-1 inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium text-zinc-200"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          立即探测
        </button>
      </div>
    );
  }

  const overseas = profile.overseas;
  const purity = describePurity(overseas?.purityScore, overseas?.purityLevel);
  const ipKind = describeIpKind(overseas);
  const riskBadges = overseas ? buildRiskBadges(overseas, profile.ipv6Leak) : [];
  const webBadge = describeOverseasWeb(profile);
  const google = profile.webChecks.find((w) => w.key === "google");
  const github = profile.webChecks.find((w) => w.key === "github");

  const handleCopyIp = async (ip: string) => {
    if (await copyText(ip)) flashCopiedIp();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      <div className="rounded-xl border border-hairline bg-well px-3.5 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-[18px] leading-none">{overseas?.flag ?? "🌐"}</span>
              {overseas ? (
                <button
                  type="button"
                  onClick={() => void handleCopyIp(overseas.ip)}
                  title="点击复制出口 IP"
                  className="group inline-flex min-w-0 items-center gap-1.5 rounded-md text-left transition hover:opacity-85"
                >
                  <span className="truncate font-mono-num text-[16px] font-semibold tracking-tight text-zinc-100">
                    {overseas.ip}
                  </span>
                  {copiedIp ? (
                    <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3 shrink-0 text-zinc-500 opacity-70 transition group-hover:opacity-100" />
                  )}
                </button>
              ) : (
                <span className="text-[14px] font-semibold text-zinc-300">海外出口暂不可达</span>
              )}
            </div>
            <div className="mt-1 truncate text-[11.5px] text-zinc-400">
              {overseas
                ? [overseas.regionLabel, overseas.asn, overseas.org].filter(Boolean).join(" · ")
                : "当前可能为纯直连或离线环境"}
            </div>
          </div>

          <div className="shrink-0 text-right">
            <div className="flex items-baseline justify-end gap-1 font-mono-num">
              <span className={`text-[21px] font-semibold leading-none ${SCORE_CLS[purity.tone]}`}>
                {overseas?.purityScore ?? "--"}
              </span>
              <span className={`rounded-full px-1.5 py-0.5 font-sans text-[11px] font-medium leading-none ${PILL_CLS[purity.tone]}`}>
                {purity.label}
              </span>
            </div>
            <div className="mt-1 text-[11px] text-zinc-500">出口纯净度</div>
          </div>
        </div>

        {(overseas || riskBadges.length > 0 || (profile.aiExit && !profile.aiSameAsOverseas)) && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-hairline pt-2">
            {overseas && (
              <span className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${PILL_CLS[ipKind.tone]}`}>
                {ipKind.label}
              </span>
            )}
            {riskBadges.map((b) => (
              <span
                key={b.label}
                className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${PILL_CLS[b.tone]}`}
              >
                {b.label}
              </span>
            ))}
            {profile.aiExit && !profile.aiSameAsOverseas && (
              <span
                title={`AI 独立出口：${profile.aiExit.ip} (${profile.aiExit.regionLabel} · ${profile.aiExit.ipKindLabel} · 纯净度 ${profile.aiExit.purityScore ?? "--"})`}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-indigo-500/14 px-2 py-0.5 text-[11px] font-medium text-indigo-400"
              >
                <Sparkles className="h-3 w-3 shrink-0" />
                AI 独立出口 {profile.aiExit.flag} {profile.aiExit.ipKindLabel}
              </span>
            )}
          </div>
        )}
      </div>

      <div>
        <div className="mb-1.5 flex items-center justify-between px-0.5 text-[11px]">
          <span className="font-medium text-zinc-400">AI 平台出口</span>
          <span className="truncate font-mono-num text-zinc-500">
            {profile.aiExit && !profile.aiSameAsOverseas
              ? `${profile.aiExit.flag} ${profile.aiExit.ip} · ${profile.aiExit.purityScore ?? "--"}分`
              : overseas
                ? "与主出口一致"
                : "实时探测"}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {profile.aiServices.map((svc) => {
            const st = describeAiStatus(svc.status);
            return (
              <div
                key={svc.key}
                title={svc.detail}
                className="min-w-0 rounded-xl border border-hairline bg-well px-2.5 py-2"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <AiBrandIcon brand={svc.key} className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate text-[12px] font-medium text-zinc-100">{svc.name}</span>
                  </span>
                  <span className="shrink-0 font-mono-num text-[11px] text-zinc-500">
                    {svc.region ?? (svc.status === "clean" ? overseas?.countryCode ?? "" : "")}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-1 text-[11px]">
                  <span className={`inline-flex items-center gap-1 whitespace-nowrap font-medium ${TEXT_CLS[st.tone]}`}>
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_CLS[st.tone]}`} />
                    {st.label}
                  </span>
                  <span className="shrink-0 font-mono-num text-zinc-400">
                    {svc.latencyMs != null ? `${svc.latencyMs}ms` : "--"}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="min-w-0 rounded-xl border border-hairline bg-well px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-zinc-400">
              <Globe2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              海外网站
            </span>
            <span className={`shrink-0 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium leading-none ${PILL_CLS[webBadge.tone]}`}>
              {webBadge.label}
            </span>
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2 truncate font-mono-num text-[11.5px] text-zinc-200">
            <span className="truncate">
              Google {profile.googleRegion ?? (google?.ok ? "可达" : "--")}
            </span>
            <span className="shrink-0 text-zinc-400">
              GH {github?.latencyMs != null ? `${github.latencyMs}ms` : "--"}
            </span>
          </div>
        </div>

        <div className="min-w-0 rounded-xl border border-hairline bg-well px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-zinc-400">
              <Home className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              国内网站
            </span>
            <span
              className={`shrink-0 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium leading-none ${
                profile.direct
                  ? profile.direct.isDirect
                    ? PILL_CLS.emerald
                    : PILL_CLS.amber
                  : PILL_CLS.zinc
              }`}
            >
              {profile.direct ? (profile.direct.isDirect ? "直连" : "经代理") : "未测"}
            </span>
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2 text-[11.5px]">
            <span className="truncate text-zinc-200" title={profile.direct?.ip ?? undefined}>
              {profile.direct?.location ?? "未获取到国内归属"}
            </span>
            <span className="shrink-0 font-mono-num text-zinc-400">
              {profile.direct?.latencyMs != null ? `${profile.direct.latencyMs}ms` : "--"}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
