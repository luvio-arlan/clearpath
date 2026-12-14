import type React from "react";
import { useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { parseReleaseNotes, type ReleaseNoteTone } from "../lib/updater";

const TONE_DOT: Record<ReleaseNoteTone, string> = {
  new: "bg-emerald-400",
  fix: "bg-amber-400",
  upgrade: "bg-sky-400",
  other: "bg-zinc-500",
};

interface ReleaseNotesListProps {
  raw?: string | null;
  /** 折叠时最多显示的条目数，超出部分可展开。 */
  maxVisible?: number;
  /** overlay 深色画布用 update-* 变量配色；设置页用主题色。 */
  variant?: "panel" | "overlay";
  className?: string;
  /** 导语已在别处展示（如 overlay 副标题）时隐藏。 */
  hideLead?: boolean;
}

/** 逐条展示更新说明：加粗标题 + 两行说明，分类用圆点颜色区分（新增 / 修复 / 升级提示）。 */
export const ReleaseNotesList: React.FC<ReleaseNotesListProps> = ({ raw, maxVisible = 4, variant = "panel", className = "", hideLead = false }) => {
  const parsed = useMemo(() => parseReleaseNotes(raw), [raw]);
  const items = parsed.items;
  const lead = hideLead ? null : parsed.lead;
  const [expanded, setExpanded] = useState(false);
  if (items.length === 0 && !lead) return null;

  const visible = expanded ? items : items.slice(0, maxVisible);
  const hidden = items.length - visible.length;
  const overlay = variant === "overlay";
  const inkStyle = overlay ? { color: "var(--update-ink)" } : undefined;
  const labelStyle = overlay ? { color: "var(--update-label)" } : undefined;

  return (
    <div
      className={`rounded-[12px] border px-4 py-3 text-left ${overlay ? "" : "border-hairline bg-well"} ${className}`.trim()}
      style={overlay ? { background: "var(--update-surface-btn)", borderColor: "var(--update-surface-border)" } : undefined}
    >
      {lead && (
        <p className={`mb-2 text-[12.5px] leading-relaxed ${overlay ? "" : "text-zinc-400"}`} style={labelStyle}>
          {lead}
        </p>
      )}
      <ul className="flex flex-col gap-2.5">
        {visible.map((item) => (
          <li key={`${item.section ?? ""}-${item.title}`} className="flex gap-2.5">
            <span aria-hidden="true" title={item.section ?? undefined} className={`mt-[7px] h-[6px] w-[6px] shrink-0 rounded-full ${TONE_DOT[item.tone]}`} />
            <div className="min-w-0 flex-1">
              <div className={`text-[13px] font-semibold leading-snug ${overlay ? "" : "text-zinc-100"}`} style={inkStyle}>
                {item.section && <span className="sr-only">{item.section}：</span>}
                {item.title}
              </div>
              {item.detail && (
                <p className={`mt-0.5 line-clamp-2 text-[12.5px] leading-relaxed ${overlay ? "" : "text-zinc-400"}`} style={labelStyle} title={item.detail}>
                  {item.detail}
                </p>
              )}
            </div>
          </li>
        ))}
      </ul>
      {(hidden > 0 || (expanded && items.length > maxVisible)) && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className={`mt-2.5 inline-flex cursor-pointer items-center gap-1 pl-[16px] text-[12px] font-medium transition hover:opacity-80 ${overlay ? "" : "text-sky-400"}`}
          style={overlay ? { color: "var(--update-subtle)" } : undefined}
        >
          {expanded ? "收起" : `展开其余 ${hidden} 条`}
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expanded ? "rotate-180" : ""}`} />
        </button>
      )}
    </div>
  );
};
