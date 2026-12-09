import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronsUpDown, Gauge, Layers, Loader2, PlugZap, RefreshCw, Search } from "lucide-react";
import { SegmentedControl } from "../ui/Controls";
import { CardHeader, GroupGlyph, IconButton, Latency, PillButton, RegionMark } from "../ui/Primitives";
import { useLines } from "../../hooks/useLines";
import { buildSections, groupCopy, LINE_SORT_OPTIONS, stripFlag, type LineSort } from "../../lib/lines";
import type { ProxyGroup, ProxyNode } from "../../types/engine";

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
    className={`flex h-9 w-full shrink-0 items-center gap-2 rounded-[10px] px-2 text-left transition-colors ${
      current ? "bg-[var(--nav-sel)]" : "hover:bg-hover"
    }`}
  >
    <span className="flex w-[26px] shrink-0 justify-center text-[var(--sys-accent)]">
      {switching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : current ? <Check className="h-3.5 w-3.5" strokeWidth={2.8} /> : null}
    </span>
    <span className={`min-w-0 flex-1 truncate text-[12.5px] ${current ? "font-semibold text-zinc-50" : "text-zinc-200"}`}>
      {stripFlag(node.name)}
    </span>
    <Latency ms={node.delayMs} pending={testing} />
  </button>
);

const StrategyRow: React.FC<{ node: ProxyNode; on: boolean; busy: boolean; leaf: string | null; onPick: () => void }> = ({
  node,
  on,
  busy,
  leaf,
  onPick,
}) => {
  const copy = groupCopy(node.name);
  return (
    <button
      type="button"
      role="option"
      aria-selected={on}
      onClick={onPick}
      className={`flex h-12 w-full shrink-0 items-center gap-3 rounded-[12px] px-2 text-left transition-colors ${
        on ? "bg-[var(--nav-sel)]" : "hover:bg-hover"
      }`}
    >
      {busy ? (
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-fill text-zinc-300">
          <Loader2 className="h-4 w-4 animate-spin" />
        </span>
      ) : (
        <GroupGlyph intent={copy.intent} active={on} />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12.5px] font-semibold leading-[18px] text-zinc-100">{copy.title}</span>
        <span className="block truncate text-[11.5px] leading-4 text-zinc-500">
          {on && leaf && copy.intent !== "direct" ? `正在使用 ${leaf}` : copy.hint}
        </span>
      </span>
      {on && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--sys-accent)]" strokeWidth={2.8} />}
    </button>
  );
};

const GroupMenu: React.FC<{ groups: ProxyGroup[]; active: ProxyGroup; onSelect: (name: string) => void }> = ({ groups, active, onSelect }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  const copy = groupCopy(active.name);
  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex h-10 w-full items-center gap-2.5 rounded-[12px] bg-fill pl-1.5 pr-2.5 text-left transition-colors hover:bg-hover"
      >
        <GroupGlyph intent={copy.intent} size="sm" />
        <span className="w-[52px] shrink-0 text-[11.5px] text-zinc-500">策略组</span>
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-zinc-100">{copy.title}</span>
        <span className="font-mono-num text-[11.5px] text-zinc-500">{groups.length}</span>
        <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
      </button>
      {open && (
        <div role="listbox" aria-label="策略组" className="liquid-toast absolute inset-x-0 top-11 z-40 max-h-[280px] overflow-y-auto rounded-[14px] p-1.5">
          {groups.map((g) => {
            const c = groupCopy(g.name);
            const on = g.name === active.name;
            return (
              <button
                key={g.name}
                type="button"
                role="option"
                aria-selected={on}
                onClick={() => {
                  onSelect(g.name);
                  setOpen(false);
                }}
                className="flex h-10 w-full items-center gap-2.5 rounded-[10px] px-1.5 text-left transition-colors hover:bg-hover"
              >
                <GroupGlyph intent={c.intent} size="sm" active={on} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-medium leading-4 text-zinc-100">{c.title}</span>
                  <span className="block truncate text-[11px] leading-4 text-zinc-500">{g.leaf ? stripFlag(g.leaf) : "未选择"}</span>
                </span>
                {on && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--sys-accent)]" strokeWidth={2.8} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

const Empty: React.FC<{ icon: React.ReactNode; title: string; hint: string }> = ({ icon, title, hint }) => (
  <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
    <span className="flex h-10 w-10 items-center justify-center rounded-full bg-fill text-zinc-400">{icon}</span>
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

  const view = useMemo(() => buildSections(activeGroup?.nodes ?? [], query, sort), [activeGroup?.nodes, query, sort]);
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
      <div className="flex flex-col gap-1 pt-1">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="line-skeleton h-9 rounded-[10px] bg-fill" style={{ animationDelay: `${i * 90}ms` }} />
        ))}
      </div>
    );
  } else if (!catalog?.connected) {
    body = <Empty icon={<PlugZap className="h-5 w-5" />} title="代理未开启" hint="开启代理后即可在这里切换策略组与线路" />;
  } else if (!activeGroup) {
    body = <Empty icon={<Layers className="h-5 w-5" />} title="没有可切换的策略组" hint="当前配置中没有可手动选择的策略组" />;
  } else if (view.total === 0 && view.groups.length === 0) {
    body = <Empty icon={<Search className="h-5 w-5" />} title={`没有匹配「${query.trim()}」的线路`} hint="试试地区名，如「日本」「香港」" />;
  } else {
    body = (
      <div role="listbox" aria-label="线路" className="flex flex-col gap-0.5 pb-1">
        {view.groups.map((g) => (
          <StrategyRow
            key={g.name}
            node={g}
            on={current === g.name}
            busy={switching === g.name}
            leaf={leaf}
            onPick={() => void pick(g.name)}
          />
        ))}
        {view.sections.map((s) => (
          <React.Fragment key={s.key}>
            <div className="flex h-8 items-end gap-2 px-2 pb-1.5">
              <RegionMark cc={s.cc} />
              <span className="text-[11.5px] font-medium text-zinc-400">{s.region}</span>
              <span className="font-mono-num text-[11.5px] text-zinc-500">{s.nodes.length}</span>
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
      className={close ? "line-sheet absolute inset-0 z-30 flex flex-col gap-2.5" : "flex h-full min-h-0 flex-col gap-2.5"}
    >
      <div className="flex shrink-0 items-center gap-2">
        {close && <IconButton label="返回" onClick={close} icon={<ChevronLeft className="h-4 w-4" />} />}
        <div className="min-w-0 flex-1">
          <CardHeader
            title="线路"
            subtitle={ready ? `${lineCount} 条 · 当前 ${leaf ?? (current === "DIRECT" ? "直连" : "未选择")}` : "实时切换，不中断连接"}
            accessory={
              <>
                <IconButton label="刷新线路" title="刷新策略组与节点状态" onClick={() => void refresh()} icon={<RefreshCw className="h-3.5 w-3.5" />} />
                <PillButton
                  disabled={!ready}
                  busy={testing}
                  onClick={() => !testing && void test()}
                  icon={<Gauge className={`h-3.5 w-3.5 text-zinc-400 ${testing ? "line-gauge-spin" : ""}`} />}
                >
                  {testing ? "测速中" : "测速"}
                </PillButton>
              </>
            }
          />
        </div>
      </div>

      {ready && activeGroup && groups.length > 1 && <GroupMenu groups={groups} active={activeGroup} onSelect={selectGroup} />}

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
