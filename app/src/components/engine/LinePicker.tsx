import React, { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, Gauge, Layers, Loader2, PlugZap, RefreshCw, Search, X } from "lucide-react";
import { Select } from "../ui/Select";
import { useModalFocus } from "../../hooks/useModalFocus";
import { SegmentedControl } from "../ui/Controls";
import { CardHeader, GroupGlyph, IconButton, Latency, RegionMark } from "../ui/Primitives";
import { useLines } from "../../hooks/useLines";
import { useScrollFade } from "../../hooks/useScrollFade";
import { isImeKey } from "../../lib/shortcuts";
import { buildSections, groupCopy, LINE_SORT_OPTIONS, lineOffset, lineOrder, stepLine, stripFlag, visibleSections, type LineSort } from "../../lib/lines";
import type { ProxyGroup, ProxyNode } from "../../types/engine";

/** 列表焦点留在 listbox 上，行只提供 id 供 aria-activedescendant 指向；虚拟行卸载时焦点不会丢。 */
interface OptionProps {
  id: string;
  position: number;
  count: number;
  cursor: boolean;
}

const optionAttrs = ({ id, position, count, cursor }: OptionProps) =>
  ({
    id,
    tabIndex: -1,
    "aria-posinset": position + 1,
    "aria-setsize": count,
    "data-cursor": cursor ? "" : undefined,
  }) as const;

interface RowProps extends OptionProps {
  node: ProxyNode;
  current: boolean;
  inUse: boolean;
  switching: boolean;
  testing: boolean;
  onPick: (name: string) => void;
}

const NodeRow = React.memo(({ node, current, inUse, switching, testing, onPick, ...option }: RowProps) => (
  <button
    type="button"
    role="option"
    {...optionAttrs(option)}
    aria-selected={current}
    onClick={() => onPick(node.name)}
    className={`line-node flex h-9 w-full shrink-0 items-center gap-2 rounded-[10px] px-2 text-left transition-colors ${
      current || inUse ? "bg-[var(--nav-sel)]" : "hover:bg-hover"
    }`}
  >
    <span className="flex w-[26px] shrink-0 justify-center text-[var(--sys-accent)]">
      {switching ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : current ? (
        <Check className="h-3.5 w-3.5" strokeWidth={2.8} />
      ) : inUse ? (
        <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[var(--sys-accent)]" />
      ) : null}
    </span>
    <span data-tip-overflow="" className={`min-w-0 flex-1 truncate text-[12.5px] ${current || inUse ? "font-semibold text-zinc-50" : "text-zinc-200"}`}>
      {stripFlag(node.name)}
    </span>
    {inUse && <span className="shrink-0 text-[11px] text-zinc-500">使用中</span>}
    <Latency ms={node.delayMs} pending={testing} />
  </button>
));

const StrategyRow: React.FC<OptionProps & { node: ProxyNode; on: boolean; busy: boolean; onPick: () => void }> = ({ node, on, busy, onPick, ...option }) => {
  const copy = groupCopy(node.name);
  return (
    <button
      type="button"
      role="option"
      {...optionAttrs(option)}
      aria-selected={on}
      title={copy.hint}
      onClick={onPick}
      className={`line-strategy flex h-12 min-w-0 w-full shrink-0 items-center gap-3 rounded-[12px] px-2 text-left transition-colors ${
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
      <span className="line-description flex min-w-0 flex-1 flex-col">
        <span data-tip-overflow="" className="block truncate text-[12.5px] font-semibold leading-[18px] text-zinc-100">
          {copy.title}
        </span>
      </span>
      {on && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--sys-accent)]" strokeWidth={2.8} />}
    </button>
  );
};

const GroupMenu: React.FC<{ groups: ProxyGroup[]; active: ProxyGroup; onSelect: (name: string) => void }> = ({ groups, active, onSelect }) => {
  return (
    <Select
      searchable
      aria-label="策略组"
      className="w-full shrink-0"
      value={active.name}
      onChange={onSelect}
      options={groups.map((g) => {
        const copy = groupCopy(g.name);
        return {
          value: g.name,
          label: copy.title,
          leading: <GroupGlyph intent={copy.intent} size="sm" active={active.name === g.name} />,
          hint: <span className="block max-w-[115px] truncate">{lineSubtitle(g, false)}</span>,
        };
      })}
    />
  );
};

const Empty: React.FC<{ icon: React.ReactNode; title: string; hint: string }> = ({ icon, title, hint }) => (
  <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
    <span className="flex h-10 w-10 items-center justify-center rounded-full bg-fill text-zinc-400">{icon}</span>
    <div className="max-w-full truncate text-[14px] font-medium text-zinc-200">{title}</div>
    <div className="max-w-full truncate text-[12px] text-zinc-500">{hint}</div>
  </div>
);

function lineSubtitle(group: ProxyGroup | null, direct: boolean): string {
  if (direct) return "直连中";
  const leaf = group?.leaf ?? group?.now;
  if (leaf === "DIRECT" || leaf === "DIRECT-V4") return "直连";
  if (leaf === "REJECT" || leaf === "REJECT-DROP") return "拦截";
  return leaf ? stripFlag(leaf) : "未选择线路";
}

function Regions({ view, renderRow }: { view: ReturnType<typeof buildSections>; renderRow: (node: ProxyNode) => React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const large = view.total > 150;
  const [box, setBox] = useState({ top: 0, height: 800, row: 40, gap: 16 });
  useLayoutEffect(() => {
    if (!large) return;
    const el = ref.current;
    const scroll = el?.closest<HTMLElement>(".line-scroll");
    if (!el || !scroll) return;
    const measure = () => {
      const css = getComputedStyle(el);
      const row = Number.parseFloat(css.getPropertyValue("--line-row"));
      const gap = Number.parseFloat(css.getPropertyValue("--line-gap"));
      setBox({ top: scroll.getBoundingClientRect().top - el.getBoundingClientRect().top, height: scroll.clientHeight, row, gap });
    };
    const move = () => {
      const top = scroll.getBoundingClientRect().top - el.getBoundingClientRect().top;
      setBox((prev) => (Math.abs(prev.top - top) < 120 ? prev : { ...prev, top }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroll);
    scroll.addEventListener("scroll", move, { passive: true });
    return () => {
      observer.disconnect();
      scroll.removeEventListener("scroll", move);
    };
  }, [large]);
  const { visible, height } = large
    ? visibleSections(view.sections, box.top, box.height, box.row, box.gap)
    : { visible: view.sections.map((section) => ({ section, start: 0, first: 0, nodes: section.nodes })), height: 0 };
  const content = visible.map(({ section: s, start, first, nodes }) => (
    // biome-ignore lint/a11y/useSemanticElements: 列表内的分组，fieldset 会带入表单语义与默认样式
    <div
      key={s.key}
      role="group"
      aria-label={`${s.region}，${s.nodes.length} 条线路`}
      className="flex flex-col gap-0.5"
      style={large ? { position: "absolute", top: start, width: "100%" } : undefined}
    >
      <div aria-hidden="true" className="line-region flex h-7 items-center gap-2 px-2" style={first ? { marginBottom: first * (box.row + 2) } : undefined}>
        <RegionMark cc={s.cc} />
        <span className="truncate text-[12px] font-semibold text-zinc-300">{s.region}</span>
      </div>
      {nodes.map(renderRow)}
    </div>
  ));
  return large ? (
    <div ref={ref} data-line-regions="" className="relative shrink-0" style={{ height }}>
      {content}
    </div>
  ) : (
    content
  );
}

/**
 * 线路列表的键盘光标：整张列表只有一个 Tab 停靠点，焦点始终在 listbox 上，光标用 aria-activedescendant 表达。
 * 光标只在当前列表内有效；换组、搜索或排序后回到已选线路，没有已选线路时落在第一项。
 */
function useLineCursor(view: ReturnType<typeof buildSections>, selected: string | null, listKey: string, onPick: (name: string) => void) {
  const listId = useId();
  const scrollRef = useScrollFade<HTMLDivElement>(listKey);
  const order = useMemo(() => lineOrder(view), [view]);
  const positions = useMemo(() => new Map(order.map((name, i) => [name, i])), [order]);
  const [moved, setMoved] = useState<{ key: string; name: string } | null>(null);
  const kept = moved?.key === listKey ? positions.get(moved.name) : undefined;
  const at = kept ?? (selected == null ? undefined : positions.get(selected)) ?? (order.length > 0 ? 0 : -1);
  const optionId = (position: number) => `${listId}-line-${position}`;

  /** 把某一项滚入视野；虚拟列表里尚未挂载的行先按行高算出位置，滚动后自会挂载。 */
  const reveal = (position: number) => {
    const scroll = scrollRef.current;
    const name = order[position];
    if (!scroll || name === undefined) return;
    const mounted = document.getElementById(optionId(position));
    if (mounted) {
      mounted.scrollIntoView({ block: "nearest" });
      return;
    }
    const regions = scroll.querySelector<HTMLElement>("[data-line-regions]");
    if (!regions) return;
    const css = getComputedStyle(regions);
    const row = Number.parseFloat(css.getPropertyValue("--line-row"));
    const offset = lineOffset(view.sections, name, row, Number.parseFloat(css.getPropertyValue("--line-gap")));
    if (offset == null) return;
    const top = regions.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop;
    scroll.scrollTop = Math.max(0, top + offset - (scroll.clientHeight - row) / 2);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isImeKey(e.nativeEvent) || e.altKey || e.metaKey || e.ctrlKey) return;
    const onList = e.target === e.currentTarget;
    const name = order[at];
    if (onList && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      if (name !== undefined && !e.repeat) onPick(name);
      return;
    }
    const next = stepLine(e.key, at, order.length);
    const target = next == null ? undefined : order[next];
    if (next == null || target === undefined) return;
    e.preventDefault();
    // 鼠标点过的行会拿到焦点，按键时先把焦点收回列表。
    if (!onList) e.currentTarget.focus({ preventScroll: true });
    setMoved({ key: listKey, name: target });
    reveal(next);
  };

  return {
    scrollRef,
    activeId: at >= 0 ? optionId(at) : undefined,
    optionProps: (name: string): OptionProps => {
      const position = positions.get(name) ?? 0;
      return { id: optionId(position), position, count: order.length, cursor: position === at };
    },
    /** 从搜索框按下方向键进入列表。 */
    enter: () => {
      scrollRef.current?.focus({ preventScroll: true });
      reveal(at);
    },
    onFocus: (e: React.FocusEvent<HTMLDivElement>) => {
      if (e.target === e.currentTarget && e.currentTarget.matches(":focus-visible")) reveal(at);
    },
    onKeyDown,
  };
}

const LineCount: React.FC<{ matched: number | null; total: number }> = ({ matched, total }) => (
  <span role="status" className={matched == null ? "sr-only" : "font-mono-num text-[12px] font-normal text-zinc-500"}>
    {matched == null ? `${total} 条` : `${matched} / ${total}`}
  </span>
);

const LineSkeleton: React.FC = () => (
  <div className="flex flex-col gap-1 pt-1">
    {[0, 1, 2, 3, 4, 5].map((i) => (
      <div key={i} className="line-skeleton h-9 rounded-[10px] bg-fill" style={{ animationDelay: `${i * 90}ms` }} />
    ))}
  </div>
);

interface LineSearchProps {
  fieldRef: React.RefObject<HTMLInputElement | null>;
  query: string;
  onChange: (query: string) => void;
  onBrowse: () => void;
  onSubmit: () => void;
}

const LineSearch: React.FC<LineSearchProps> = ({ fieldRef, query, onChange, onBrowse, onSubmit }) => {
  return (
    <div className="relative min-w-0 flex-1">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
      <input
        ref={fieldRef}
        value={query}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (isImeKey(e.nativeEvent)) return;
          if (e.key === "Enter" && query.trim()) onSubmit();
          else if (e.key === "ArrowDown") {
            e.preventDefault();
            onBrowse();
          } else if (e.key === "Escape" && query) {
            e.preventDefault();
            onChange("");
          }
        }}
        placeholder="搜索"
        aria-label="搜索线路"
        className="ui-field h-8 w-full text-[12px]"
        type="search"
        style={{ paddingLeft: 30, paddingRight: query ? 32 : undefined }}
      />
      {query && (
        <button
          type="button"
          aria-label="清空搜索"
          onClick={() => {
            onChange("");
            fieldRef.current?.focus();
          }}
          className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-hover hover:text-zinc-100"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
};

interface LineHeadingProps {
  lines: ReturnType<typeof useLines>;
  ready: boolean;
  direct: boolean;
  matched: number | null;
  total: number;
  onBack?: () => void;
}

const LineHeading: React.FC<LineHeadingProps> = ({ lines, ready, direct, matched, total, onBack }) => {
  const { activeGroup, testing, switching, refresh, test } = lines;
  const title = ready ? (
    <span className="flex items-baseline gap-2.5">
      线路
      <LineCount matched={matched} total={total} />
    </span>
  ) : (
    "线路"
  );
  const subtitle = ready && (
    <span className="block truncate" data-tip-overflow="">
      {lineSubtitle(activeGroup, direct)}
    </span>
  );
  return (
    <div className="line-heading flex shrink-0 items-center gap-2">
      {onBack && <IconButton label="返回" onClick={onBack} icon={<ChevronLeft className="h-4 w-4" />} />}
      <div className="min-w-0 flex-1">
        <CardHeader
          title={title}
          subtitle={subtitle}
          accessory={
            <>
              <IconButton
                label="刷新线路"
                disabled={!!switching}
                title="刷新策略组与节点状态"
                onClick={() => void refresh()}
                icon={<RefreshCw className="h-3.5 w-3.5" />}
              />
              <IconButton
                label={testing ? "测速中" : "测速"}
                disabled={!ready || !!switching}
                busy={testing}
                onClick={() => void test()}
                icon={<Gauge className={`h-3.5 w-3.5 ${testing ? "line-gauge-spin" : ""}`} />}
              />
            </>
          }
        />
      </div>
    </div>
  );
};

interface LinePickerProps {
  closing?: boolean;
  onRequestClose?: () => void;
  footer?: React.ReactNode;
  direct?: boolean;
}

export const LinePicker: React.FC<LinePickerProps> = (props) => {
  const lines = useLines();
  return <LinePickerContent {...props} lines={lines} />;
};

/** @public Rendered directly by `qa/render.jsx`, which imports it dynamically after stubbing `window`, a use knip cannot see. */
export const LinePickerContent: React.FC<LinePickerProps & { lines: ReturnType<typeof useLines> }> = ({
  closing = false,
  onRequestClose: close,
  footer,
  direct = false,
  lines,
}) => {
  const { catalog, groups, activeGroup, selectGroup, testing, switching, error, select } = lines;
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<LineSort>("default");

  const view = useMemo(() => buildSections(activeGroup?.nodes ?? [], query, sort), [activeGroup?.nodes, query, sort]);
  const pick = useCallback(
    async (name: string) => {
      if ((await select(name)) && close && groups.length <= 1) close();
    },
    [select, close, groups.length],
  );
  const current = activeGroup?.now ?? null;
  const listKey = JSON.stringify([activeGroup?.name, query, sort]);
  const cursor = useLineCursor(view, current, listKey, pick);
  const pickOnly = useCallback(() => {
    const only = view.total === 1 ? view.sections[0]?.nodes[0] : undefined;
    if (only) void pick(only.name);
  }, [view, pick]);
  const ready = Boolean(catalog?.connected && activeGroup);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const modal = !!close && !closing;
  useModalFocus({
    active: modal,
    panelRef,
    initialFocusRef: panelRef,
    onEscape: () => {
      if (!query) return close?.();
      setQuery("");
      searchRef.current?.focus({ preventScroll: true });
    },
  });
  useLayoutEffect(() => {
    // 异步加载期间先聚焦面板。用户已移到其他控件时不抢回焦点。
    if (!modal || !ready || document.activeElement !== panelRef.current) return;
    (searchRef.current ?? cursor.scrollRef.current)?.focus({ preventScroll: true });
  }, [modal, ready, cursor.scrollRef]);
  const lineCount = useMemo(() => activeGroup?.nodes.filter((n) => n.kind !== "group" && n.kind !== "direct").length ?? 0, [activeGroup]);

  let body: React.ReactNode;
  if (!catalog && !error) {
    body = <LineSkeleton />;
  } else if (!catalog?.connected) {
    body = <Empty icon={<PlugZap className="h-5 w-5" />} title="等待连接" hint="连接后可测速和切换线路" />;
  } else if (!activeGroup) {
    body = <Empty icon={<Layers className="h-5 w-5" />} title="没有可切换的线路" hint="当前配置未提供手动选择组" />;
  } else if (view.total === 0 && view.groups.length === 0) {
    body = <Empty icon={<Search className="h-5 w-5" />} title={`没有匹配「${query.trim()}」的线路`} hint="试试地区名，如「日本」「香港」" />;
  } else {
    body = (
      <div className="line-list flex shrink-0 flex-col gap-1.5 pb-1">
        {view.groups.length > 0 && (
          // biome-ignore lint/a11y/useSemanticElements: 自绘线路列表，原生 select 无法承载分组与延迟信息
          <div role="group" aria-label="线路策略" className={`line-strategies grid grid-cols-1 gap-1 ${view.groups.length === 2 ? "line-pair" : ""}`}>
            {view.groups.map((g) => (
              <StrategyRow
                key={g.name}
                {...cursor.optionProps(g.name)}
                node={g}
                on={current === g.name}
                busy={switching === g.name}
                onPick={() => void pick(g.name)}
              />
            ))}
          </div>
        )}
        <Regions
          view={view}
          renderRow={(n) => (
            <NodeRow
              key={n.name}
              {...cursor.optionProps(n.name)}
              node={n}
              current={current === n.name}
              inUse={!direct && current !== n.name && activeGroup?.leaf === n.name}
              switching={switching === n.name}
              testing={testing}
              onPick={pick}
            />
          )}
        />
      </div>
    );
  }

  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: role 在 dialog 与 region 间切换，两者都支持 aria-label
    <div
      ref={panelRef}
      role={close ? "dialog" : "region"}
      aria-modal={modal || undefined}
      tabIndex={close ? -1 : undefined}
      inert={closing}
      aria-label="选择线路"
      data-short-list={ready && lineCount <= 5 && !query.trim() ? "" : undefined}
      data-state={closing ? "closing" : "open"}
      className={`line-picker flex min-h-0 flex-col ${close ? "line-sheet absolute inset-0 z-30" : "h-full"}`}
    >
      <LineHeading lines={lines} ready={ready} direct={direct} matched={query.trim() ? view.total : null} total={lineCount} onBack={close} />

      {ready && activeGroup && groups.length > 1 && <GroupMenu groups={groups} active={activeGroup} onSelect={selectGroup} />}

      {ready && (lineCount > 5 || query.trim().length > 0) && (
        <div className="line-filters flex shrink-0 items-center gap-2">
          <LineSearch fieldRef={searchRef} query={query} onChange={setQuery} onBrowse={cursor.enter} onSubmit={pickOnly} />
          <SegmentedControl label="排序" size="sm" value={sort} options={LINE_SORT_OPTIONS} onChange={setSort} />
        </div>
      )}

      <div
        ref={cursor.scrollRef}
        key={listKey}
        className="line-scroll -mx-1 flex min-h-0 flex-1 flex-col overflow-y-auto px-1"
        role="listbox"
        aria-label="线路"
        aria-activedescendant={ready ? cursor.activeId : undefined}
        tabIndex={ready && cursor.activeId ? 0 : -1}
        onFocus={cursor.onFocus}
        onKeyDown={cursor.onKeyDown}
      >
        {body}
      </div>
      {error && (
        <div className="shrink-0 truncate px-1 text-[11.5px] text-rose-300" title={error}>
          {error}
        </div>
      )}
      {footer}
    </div>
  );
};
