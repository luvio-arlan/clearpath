import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import { HelpCircle } from "lucide-react";
import { humanizeFindingEvidence } from "../lib/ipCareFormat";
import type { IpCareFinding } from "../types/telemetry";

const SEV: Record<string, [string, string, string]> = {
  P0: ["border-rose-500/35 bg-rose-500/12 text-rose-300", "bg-rose-400", "高危"],
  P1: ["border-amber-500/35 bg-amber-500/12 text-amber-300", "bg-amber-400", "关注"],
  P2: ["border-sky-500/30 bg-sky-500/12 text-sky-300", "bg-sky-400", "提示"],
};

const FindingRow: React.FC<{ item: IpCareFinding }> = ({ item }) => {
  const id = useId();
  const ref = useRef<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hovered || pinned;

  useEffect(() => {
    if (!pinned) return;
    const ac = new AbortController();
    const s = { capture: true, signal: ac.signal };
    document.addEventListener("pointerdown", (e) => !ref.current?.contains(e.target as Node) && setPinned(false), s);
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape") return;
        setPinned(false);
        setHovered(false);
      },
      s,
    );
    return () => ac.abort();
  }, [pinned]);

  const [badge, dot, label] = SEV[item.severity] ?? ["border-emerald-500/30 bg-emerald-500/12 text-emerald-300", "bg-emerald-400", "正常"];
  const evidence = humanizeFindingEvidence(item.evidence, item.code);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 悬停只追加详情浮层，内部按钮本身可聚焦、可点击
    <div ref={ref} className="relative" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setPinned((v) => !v)}
        onFocus={(e) => e.currentTarget.matches(":focus-visible") && setHovered(true)}
        onBlur={() => setHovered(false)}
        className="group flex w-full items-center justify-between gap-3 rounded-xl border border-hairline bg-well px-3.5 py-2.5 text-left text-[12px] hover:bg-hover"
      >
        <span className="flex min-w-0 shrink-0 items-center gap-2.5">
          <span className={`shrink-0 rounded-md border px-2 py-0.5 font-mono-num text-[11px] font-semibold ${badge}`}>{item.severity}</span>
          <span className="truncate font-medium text-zinc-100">{item.title}</span>
        </span>
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[11.5px] text-zinc-400">{item.action}</span>
          <HelpCircle className="h-3.5 w-3.5 shrink-0 text-zinc-500 group-hover:text-zinc-300" />
        </span>
      </button>
      <div id={id} hidden={!open} className="absolute bottom-full left-0 z-30 pb-2">
        <div role="tooltip" className="float-surface float-menu rounded-2xl p-3.5 text-left" style={{ width: 360, maxWidth: "calc(100vw - 48px)" }}>
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2">
              <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
              <span className="truncate text-[12.5px] font-semibold text-zinc-100">{item.title}</span>
            </span>
            <span className={`shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono-num text-[11px] font-medium ${badge}`}>
              {item.severity} · {label}
            </span>
          </div>
          {evidence && (
            <div className="mt-2.5 rounded-xl border border-hairline bg-well px-3 py-2">
              <div className="text-[11px] font-medium text-zinc-500">判定依据</div>
              <p className="mt-0.5 text-[12px] leading-relaxed text-zinc-200">{evidence}</p>
            </div>
          )}
          <div className="mt-2.5 border-t border-hairline pt-2.5">
            <div className="text-[11px] font-medium text-emerald-400">处理建议</div>
            <p className="mt-0.5 text-[12px] leading-relaxed text-zinc-300">{item.action}</p>
          </div>
        </div>
      </div>
    </div>
  );
};

export const IpCareFindingList: React.FC<{ findings: readonly IpCareFinding[] }> = ({ findings }) => (
  <div className="mb-3.5 space-y-2">
    {findings.map((item) => (
      <FindingRow key={`${item.code}-${item.title}`} item={item} />
    ))}
  </div>
);
