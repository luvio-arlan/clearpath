import type React from "react";
import { ArrowRight, Loader2, RefreshCw } from "lucide-react";
import { cleanLabel, flagToCc } from "../../lib/display";
import { normalizeRuleType, ruleTypeLabel, targetTone, type HostVerdict, type TargetTone } from "../../lib/rules";
import type { RouteExit } from "../../lib/ruleExits";
import type { RouteTraceState } from "../../hooks/useRouteTrace";
import type { DirectExitInfo } from "../../types/engine";
import { RegionMark } from "../ui/RegionMark";
import { ExitInline, routeName } from "./RouteExit";

const TONE: Record<TargetTone, string> = {
  proxy: "bg-sky-500/12 text-sky-300",
  direct: "bg-emerald-500/12 text-emerald-300",
  reject: "bg-fill text-zinc-400",
};

export const Target: React.FC<{ target: string }> = ({ target }) => (
  <span
    className={`inline-flex h-[22px] max-w-[140px] shrink-0 items-center truncate whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium ${TONE[targetTone(target)]}`}
  >
    {routeName(target)}
  </span>
);

const Arrow = () => <ArrowRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />;
const Muted: React.FC<{ children: React.ReactNode }> = ({ children }) => <span className="truncate text-[12.5px] text-zinc-500">{children}</span>;

interface Props {
  verdict: HostVerdict;
  live: RouteTraceState & { retry: () => void };
  tracedIndex: number;
  staticExit: RouteExit | undefined;
  direct: DirectExitInfo | null;
}

const LiveRoute: React.FC<{ live: Props["live"]; direct: DirectExitInfo | null }> = ({ live, direct }) => {
  const t = live.trace;
  if (!t) return null;
  const group = t.chains[t.chains.length - 1] ?? "";
  const leaf = t.chains[0] ?? "";
  if (t.outcome === "direct") {
    return (
      <div className="flex min-w-0 items-center gap-2.5">
        <Target target={group} />
        <Arrow />
        <ExitInline exit={{ target: group, tone: "direct", leaf: "DIRECT", kind: "direct", detail: null, direct }} />
      </div>
    );
  }
  if (t.outcome === "reject") {
    return (
      <div className="flex min-w-0 items-center gap-2.5">
        <Target target={group} />
        <Arrow />
        <Muted>已拦截，不出站</Muted>
      </div>
    );
  }
  return (
    <>
      <div className="flex min-w-0 items-center gap-2.5">
        <Target target={group} />
        {t.chains.length > 1 && (
          <>
            <Arrow />
            <RegionMark cc={live.exit?.countryCode ?? flagToCc(leaf)} flag={live.exit?.flag} />
            <span className="truncate text-[13px] text-zinc-200" title={leaf}>
              {cleanLabel(leaf)}
            </span>
          </>
        )}
      </div>
      <div className="flex h-7 min-w-0 items-center gap-2.5">
        <span className="w-[52px] shrink-0 text-[12px] text-zinc-500">真实出口</span>
        {live.exit ? (
          <ExitInline exit={{ target: group, tone: "proxy", leaf, kind: "measured", detail: live.exit, direct: null }} />
        ) : live.probing ? (
          <span className="flex items-center gap-1.5 text-[12.5px] text-zinc-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            正在经该节点实测出口 IP…
          </span>
        ) : (
          <Muted>{live.error ?? "未取得出口 IP"}</Muted>
        )}
        {!live.probing && (
          <button
            type="button"
            aria-label="重新实测出口"
            title="重新实测出口"
            onClick={live.retry}
            className="ml-auto inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-hover hover:text-zinc-200"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </>
  );
};

/** 网址查询结果：内核实测优先；未开代理或实测失败时退回静态推测并标明。 */
export const RouteVerdict: React.FC<Props> = ({ verdict, live, tracedIndex, staticExit, direct }) => {
  const t = live.host === verdict.host ? live.trace : null;
  const resolved = t && (t.outcome === "proxy" || t.outcome === "direct" || t.outcome === "reject");
  const unreached = t && !resolved;
  const header = resolved
    ? `内核实测 · ${tracedIndex >= 0 ? `第 ${tracedIndex + 1} 条 · ` : ""}${ruleTypeLabel(normalizeRuleType(t.rule))}`
    : verdict.hit
      ? `${live.tracing ? "" : "推测 · "}第 ${verdict.hit.index + 1} 条 · ${ruleTypeLabel(verdict.hit.rule.type)}`
      : null;
  const maybe = !resolved && verdict.maybe && (!verdict.hit || verdict.maybe.index < verdict.hit.index) ? verdict.maybe : null;

  return (
    <div className="mt-3 flex flex-col gap-2.5 rounded-xl bg-fill px-3.5 py-3">
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        <span className="truncate font-mono-num text-[14px] font-semibold text-zinc-50">{verdict.host}</span>
        <span
          className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[12px] text-zinc-500"
          title={t ? `${t.rule} ${t.rulePayload}`.trim() : verdict.hit?.rule.raw}
        >
          {live.tracing && <Loader2 className="h-3 w-3 animate-spin" />}
          {live.tracing ? "内核实测中" : header}
        </span>
      </div>
      {resolved ? (
        <LiveRoute live={live} direct={direct} />
      ) : verdict.hit ? (
        <div className="flex min-w-0 items-center gap-2.5">
          <Target target={verdict.hit.rule.target} />
          <Arrow />
          {staticExit ? <ExitInline exit={staticExit} /> : <Muted>出口未知</Muted>}
        </div>
      ) : (
        <div className="text-[13px] text-zinc-400">没有规则能判断这个网址</div>
      )}
      {unreached && <div className="truncate text-[12px] text-amber-300">内核没有建立这条连接：可能被拦截，或线路当前不可用</div>}
      {!t && live.error && live.host === verdict.host && <div className="truncate text-[12px] text-zinc-500">内核实测失败：{live.error}</div>}
      {maybe && (
        <div className="truncate text-[12px] text-amber-300" title={maybe.rule.raw}>
          第 {maybe.index + 1} 条「{ruleTypeLabel(maybe.rule.type)} {maybe.rule.payload}」可能更早命中{live.host ? "" : "，开启代理后可实测"}
        </div>
      )}
    </div>
  );
};
