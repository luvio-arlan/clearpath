import React from "react";
import { cleanLabel, flagToCc, groupIntent } from "../../lib/display";
import { describeIpKind, describePurity } from "../../lib/exitProfile";
import { targetLabel } from "../../lib/rules";
import type { Destination, RouteExit } from "../../lib/ruleExits";
import { GroupGlyph, RegionMark, TONE_TEXT } from "../ui/Primitives";
import { Pill } from "../engine/ExitProfilePanel";

export const routeName = (target: string) => targetLabel(target, cleanLabel);

/** 一条走向最终从哪个 IP 出去、性质如何；未实测的如实标注，不做推断。 */
export const ExitInline: React.FC<{ exit: RouteExit; compact?: boolean }> = ({ exit, compact }) => {
  if (exit.kind === "reject") return <span className="text-[12.5px] text-zinc-500">不出站</span>;
  if (exit.kind === "direct") {
    const where = exit.direct?.location?.replace(/\s*·\s*/g, " ").trim();
    return (
      <span className="flex min-w-0 items-center gap-2">
        <RegionMark cc="CN" />
        <span className="truncate text-[13px] font-medium text-zinc-200">{where || "本机网络"}</span>
      </span>
    );
  }
  if (exit.kind === "unknown") return <span className="truncate text-[12.5px] text-zinc-500">开启代理后实测</span>;
  if (exit.kind === "unmeasured" || !exit.detail) {
    return (
      <span className="flex min-w-0 items-center gap-2">
        <RegionMark flag={exit.leaf} />
        <span className="truncate text-[12.5px] text-zinc-300">{cleanLabel(exit.leaf)}</span>
        <span className="shrink-0 whitespace-nowrap text-[12px] text-zinc-500">未实测</span>
      </span>
    );
  }
  const d = exit.detail;
  const purity = describePurity(d.purityScore, d.purityLevel);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <RegionMark cc={d.countryCode} flag={d.flag} />
      <span className="truncate font-mono-num text-[13px] font-semibold text-zinc-50">{d.ip}</span>
      {!compact && <Pill badge={describeIpKind(d)} />}
      <span className={`w-7 shrink-0 text-right font-mono-num text-[13.5px] font-semibold ${TONE_TEXT[purity.tone]}`}>
        {d.purityScore ?? "--"}
      </span>
    </span>
  );
};

/** 规则行尾的极简出口标记：只给地区，详细信息看「出口去向」。 */
export const ExitMark: React.FC<{ exit: RouteExit | undefined }> = ({ exit }) => {
  if (!exit || exit.kind === "reject" || exit.kind === "unknown") return <span className="w-[26px] shrink-0" />;
  if (exit.kind === "direct") return <RegionMark cc="CN" />;
  return <RegionMark cc={exit.detail?.countryCode ?? flagToCc(exit.leaf)} flag={exit.detail?.flag} />;
};

const glyphIntent = (exit: RouteExit) => (exit.kind === "direct" ? "direct" : exit.kind === "reject" ? "reject" : groupIntent(exit.target));

export const DestinationRow: React.FC<{ dest: Destination; active: boolean; onClick: () => void }> = ({ dest, active, onClick }) => {
  const { exit, count } = dest;
  const via = exit.kind === "measured" && exit.leaf && exit.leaf !== exit.target ? cleanLabel(exit.leaf) : null;
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`ui-row flex h-[52px] w-full shrink-0 items-center gap-3 px-3.5 text-left transition-colors ${active ? "bg-fill" : "hover:bg-hover"}`}
    >
      <GroupGlyph intent={glyphIntent(exit)} active={active} size="sm" />
      <span className="flex w-[34%] min-w-0 shrink-0 flex-col">
        <span className="truncate text-[13px] font-semibold text-zinc-100">{routeName(exit.target)}</span>
        <span className="truncate font-mono-num text-[11.5px] text-zinc-500">
          {count} 条{via ? ` · ${via}` : ""}
        </span>
      </span>
      <span className="flex min-w-0 flex-1 justify-end">
        <ExitInline exit={exit} />
      </span>
    </button>
  );
};
