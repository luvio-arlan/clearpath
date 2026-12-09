import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowRightCircle,
  Check,
  ChevronLeft,
  Gauge,
  Layers,
  LifeBuoy,
  Loader2,
  PlugZap,
  RefreshCw,
  Search,
  Sparkles,
} from "lucide-react";
import { SegmentedControl } from "../ui/Controls";
import { useLines } from "../../hooks/useLines";
import {
  buildSections,
  delayTone,
  formatDelay,
  groupCopy,
  LINE_SORT_OPTIONS,
  stripFlag,
  type DelayTone,
  type LineSort,
} from "../../lib/lines";
import type { ProxyNode } from "../../types/engine";

const PILL: Record<DelayTone, string> = {
  good: "bg-emerald-500/14 text-emerald-300",
  fair: "bg-amber-500/14 text-amber-300",
  slow: "bg-orange-500/14 text-orange-300",
  fail: "bg-rose-500/12 text-rose-300",
  unknown: "bg-zinc-500/12 text-zinc-400",
};

const GROUP_ICON: Record<string, React.ReactNode> = {
  "⚡ 自动测速": <Sparkles className="h-4 w-4" />,
  "♻️ 故障转移": <LifeBuoy className="h-4 w-4" />,
  DIRECT: <ArrowRightCircle className="h-4 w-4" />,
};

const DelayPill: React.FC<{ ms: number | null; pending: boolean }> = ({ ms, pending }) => (
  <span
    className={`inline-flex h-[20px] w-[54px] shrink-0 items-center justify-center rounded-full font-mono-num text-[11px] font-medium ${
      PILL[delayTone(ms)]
    } ${pending ? "line-pill-pending" : ""}`}
  >
    {formatDelay(ms)}
  </span>
);

interface RowProps {
  node: ProxyNode;
  current: boolean;
  switching: boolean;
  testing: boolean;
  onPick: (name: string) => void;
}

const NodeRow: React.FC<RowProps> = ({ node, current, switching, testing, onPick }) => (
  <button
    type="button"
    role="option"
    aria-selected={current}
    onClick={() => onPick(node.name)}
    className={`flex h-9 w-full shrink-0 items-center gap-2 rounded-xl px-2.5 text-left transition-colors ${
      current ? "bg-[var(--nav-sel)]" : "hover:bg-[var(--capsule-hover)]"
    }`}
  >
    <span className="flex w-4 shrink-0 justify-center text-emerald-300">
      {switching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : current ? <Check className="h-3.5 w-3.5" strokeWidth={2.6} /> : null}
    </span>
    <span className={`min-w-0 flex-1 truncate text-[12.5px] ${current ? "font-semibold text-zinc-50" : "text-zinc-200"}`}>
      {stripFlag(node.name)}
    </span>
    <DelayPill ms={node.delayMs} pending={testing} />
  </button>
);

const Empty: React.FC<{ icon: React.ReactNode; title: string; hint: string }> = ({ icon, title, hint }) => (
  <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
    <span className="flex h-10 w-10 items-center justify-center rounded-full bg-zinc-500/12 text-zinc-400">{icon}</span>
    <div className="text-[13px] font-medium text-zinc-200">{title}</div>
    <div className="text-[11.5px] leading-relaxed text-zinc-500">{hint}</div>
  </div>
);

interface LinePickerProps {
  closing?: boolean;
  onRequestClose?: () => void;
  footer?: React.ReactNode;
}

export const LinePicker: React.FC<LinePickerProps> = ({ closing = false, onRequestClose: close, footer }) => {
  const { catalog, groups, activeGroup, selectGroup, testing, switching, error, refresh, test, select } = useLines();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<LineSort>("default");

  useEffect(() => {
    if (!close) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  const view = useMemo(
    () => buildSections(activeGroup?.nodes ?? [], query, sort),
    [activeGroup?.nodes, query, sort]
  );
  const pick = async (name: string) => {
    if ((await select(name)) && close && groups.length <= 1) window.setTimeout(close, 260);
  };
  const current = activeGroup?.now ?? null;
  const leaf = activeGroup?.leaf ? stripFlag(activeGroup.leaf) : null;
  const ready = Boolean(catalog?.connected && activeGroup);
  const lineCount = activeGroup?.nodes.filter((n) => n.kind !== "group" && n.kind !== "direct").length ?? 0;

  let body: React.ReactNode;
  if (!catalog && !error) {
    body = (
      <div className="flex flex-col gap-1.5 pt-1">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="line-skeleton h-9 rounded-xl bg-zinc-500/10" style={{ animationDelay: `${i * 90}ms` }} />
        ))}
      </div>
    );
  } else if (!catalog?.connected) {
    body = <Empty icon={<PlugZap className="h-5 w-5" />} title="引擎未运行" hint="开启「接管全部流量」后即可在这里切换策略组与线路" />;
  } else if (!activeGroup) {
    body = <Empty icon={<Layers className="h-5 w-5" />} title="没有可切换的线路组" hint="当前内核配置中没有手动选择组" />;
  } else if (view.total === 0 && view.groups.length === 0) {
    body = <Empty icon={<Search className="h-5 w-5" />} title={`没有匹配「${query.trim()}」的线路`} hint="试试地区名，如「日本」「香港」" />;
  } else {
    body = (
      <div role="listbox" aria-label="线路" className="flex flex-col gap-0.5 pb-1">
        {view.groups.map((g) => {
          const copy = groupCopy(g.name);
          const on = current === g.name;
          return (
            <button
              key={g.name}
              type="button"
              role="option"
              aria-selected={on}
              onClick={() => void pick(g.name)}
              className={`flex h-[46px] w-full shrink-0 items-center gap-2.5 rounded-xl px-2.5 text-left transition-colors ${
                on ? "bg-[var(--nav-sel)]" : "hover:bg-[var(--capsule-hover)]"
              }`}
            >
              <span
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                  on
                    ? g.kind === "direct"
                      ? "bg-amber-500/16 text-amber-300"
                      : "bg-emerald-500/16 text-emerald-300"
                    : "bg-sky-500/12 text-sky-300"
                }`}
              >
                {switching === g.name ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  GROUP_ICON[g.name] ?? <Layers className="h-4 w-4" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-semibold text-zinc-100">{copy.title}</span>
                <span className="block truncate text-[11px] text-zinc-500">
                  {on && leaf && g.kind !== "direct" ? `正在使用 ${leaf}` : copy.hint}
                </span>
              </span>
              {on && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-300" strokeWidth={2.6} />}
            </button>
          );
        })}
        {view.sections.map((s) => (
          <React.Fragment key={s.key}>
            <div className="flex items-center gap-1.5 px-2.5 pb-0.5 pt-2 text-[11px] text-zinc-500">
              <span className="text-[12px] leading-none">{s.flag}</span>
              <span className="font-medium text-zinc-400">{s.region}</span>
              <span className="font-mono-num">{s.nodes.length}</span>
            </div>
            {s.nodes.map((n) => (
              <NodeRow
                key={n.name}
                node={n}
                current={current === n.name}
                switching={switching === n.name}
                testing={testing}
                onPick={(name) => void pick(name)}
              />
            ))}
          </React.Fragment>
        ))}
      </div>
    );
  }

  return (
    <div
      role={close ? "dialog" : "region"}
      aria-label="选择线路"
      data-state={closing ? "closing" : "open"}
      className={close ? "line-sheet absolute inset-0 z-30 flex flex-col gap-2" : "flex h-full min-h-0 flex-col gap-2"}
    >
      <header className="flex h-8 shrink-0 items-center gap-2">
        {close && (
          <button
            type="button"
            aria-label="返回"
            onClick={close}
            className="lg-glass-pill flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-200"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13.5px] font-semibold tracking-tight text-zinc-100">
            {activeGroup && groups.length > 1 ? activeGroup.name : "选择线路"}
          </div>
          <div className="truncate text-[11px] text-zinc-500">
            {ready ? `${lineCount} 条线路 · 当前 ${leaf ?? (current === "DIRECT" ? "直连" : "未选择")}` : "实时切换，无需重启内核"}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          title="刷新策略组与节点状态"
          aria-label="刷新线路"
          className="lg-glass-pill flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-300"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={!ready}
          aria-busy={testing}
          onClick={() => !testing && void test()}
          className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] font-medium text-zinc-200 disabled:opacity-50"
        >
          <Gauge className={`h-3.5 w-3.5 text-sky-300 ${testing ? "line-gauge-spin" : ""}`} />
          {testing ? "测速中" : "测速"}
        </button>
      </header>

      {ready && groups.length > 1 && (
        <div className="scrollbar-none -mx-0.5 flex shrink-0 items-center gap-1.5 overflow-x-auto px-0.5 pb-0.5">
          {groups.map((g) => {
            const active = g.name === activeGroup?.name;
            return (
              <button
                key={g.name}
                type="button"
                onClick={() => selectGroup(g.name)}
                title={`${g.name}${g.now ? ` · ${g.now}` : ""}`}
                className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[11.5px] font-medium transition ${
                  active
                    ? "bg-emerald-500/18 text-emerald-300 ring-1 ring-inset ring-emerald-500/35"
                    : "bg-fill text-zinc-400 hover:bg-hover hover:text-zinc-200"
                }`}
              >
                <span>{g.name}</span>
              </button>
            );
          })}
        </div>
      )}

      {ready && (lineCount > 5 || query.trim().length > 0) && (
        <div className="flex shrink-0 items-center gap-2">
          <label className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索地区或线路"
              aria-label="搜索线路"
              className="ui-field h-8 w-full text-[12px]"
              style={{ paddingLeft: 30 }}
            />
          </label>
          <SegmentedControl label="排序" size="sm" value={sort} options={LINE_SORT_OPTIONS} onChange={setSort} />
        </div>
      )}

      <div className="line-scroll -mx-1 flex min-h-0 flex-1 flex-col overflow-y-auto px-1">{body}</div>
      {error && (
        <div className="shrink-0 truncate px-1 text-[11.5px] text-rose-300" title={error}>
          {error}
        </div>
      )}
      {footer}
    </div>
  );
};
