import { isImeKey } from "../lib/shortcuts";
import type React from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, GripVertical, Pencil, Search, Trash2, X } from "lucide-react";
import { useAnimatedPresence } from "./AnimatedModal";
import { RegionMark } from "./ui/RegionMark";
import { useAnchoredPosition } from "../hooks/useAnchoredPosition";
import type { NodeConfig } from "../types/telemetry";
import { cleanLabel } from "../lib/display";
import { dragBounds, moveItem, normalizeNodeName, resolveDropIndex, type VerticalSpan } from "../lib/nodeOrder";
import { filterNodes } from "../lib/nodeFilter";

interface ActiveDrag {
  id: string;
  origin: number;
  target: number;
  dy: number;
  step: number;
}

const EXIT_HINT: Record<string, string> = {
  出口: "自动识别：本机代理当前出口 IP 落在这台 VPS（在「代理」页切换线路即可改变）",
  "AI 出口": "自动识别：AI 流量出口 IP 落在这台 VPS（由「规则」页的 AI 分流决定）",
};
export const exitHint = (tag: string | undefined) => (tag ? EXIT_HINT[tag] : undefined);
export const nodeLabel = (n: NodeConfig) => cleanLabel(n.city) || n.city;

export const ExitPill: React.FC<{ tag: string; className?: string }> = ({ tag, className = "" }) => (
  <span
    title={exitHint(tag)}
    className={`shrink-0 whitespace-nowrap rounded-full bg-emerald-500/15 px-1.5 text-[11px] font-medium leading-[18px] text-emerald-300 ${className}`}
  >
    {tag}
  </span>
);

export const NodeRenameEditor: React.FC<{ node: NodeConfig; onCommit: (id: string, name: string) => void; onCancel: () => void }> = ({
  node,
  onCommit,
  onCancel,
}) => {
  const ref = useRef<HTMLInputElement | null>(null);
  const done = useRef(false);
  const [draft, setDraft] = useState(() => nodeLabel(node));
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const next = save ? normalizeNodeName(draft) : "";
    if (next && next !== nodeLabel(node).trim()) onCommit(node.id, next);
    else onCancel();
  };
  return (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-1">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <RegionMark flag={node.flag} />
          <input
            ref={ref}
            type="text"
            value={draft}
            maxLength={64}
            aria-label="修改节点名称"
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => finish(true)}
            onKeyDown={(e) => {
              if (isImeKey(e.nativeEvent) || (e.key !== "Enter" && e.key !== "Escape")) return;
              e.preventDefault();
              e.stopPropagation();
              finish(e.key === "Enter");
            }}
            className="h-[22px] min-w-0 flex-1 rounded-md border border-emerald-500/50 bg-well px-1.5 text-[13px] font-medium text-zinc-100 outline-none"
          />
        </div>
        <span className="mt-0.5 block truncate pl-[34px] font-mono-num text-[11px] text-zinc-500">{node.host}</span>
      </div>
      <span className="flex shrink-0 items-center gap-0.5 pl-1">
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => finish(true)}
          title="保存名称"
          aria-label="保存名称"
          className="rounded-full p-1 text-emerald-400 hover:bg-emerald-500/15"
        >
          <Check className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => finish(false)}
          title="取消重命名"
          aria-label="取消重命名"
          className="rounded-full p-1 text-zinc-400 hover:bg-hover hover:text-zinc-200"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </span>
    </div>
  );
};

export const NodeActionBtns: React.FC<{ label: string; className: string; onEdit: () => void; onDelete: () => void }> = ({
  label,
  className,
  onEdit,
  onDelete,
}) => (
  <span className={`items-center gap-0.5 ${className}`}>
    <button
      type="button"
      data-node-action=""
      onClick={onEdit}
      title="重命名节点"
      aria-label={`重命名节点 ${label}`}
      className="rounded-full p-1 text-zinc-500 hover:bg-hover hover:text-zinc-200"
    >
      <Pencil className="h-3 w-3" />
    </button>
    <button
      type="button"
      data-node-action=""
      onClick={onDelete}
      title="移除节点"
      aria-label={`移除节点 ${label}`}
      className="rounded-full p-1 text-zinc-500 hover:bg-rose-500/15 hover:text-rose-400"
    >
      <Trash2 className="h-3 w-3" />
    </button>
  </span>
);

function dragStyle(d: ActiveDrag | null, id: string, idx: number): React.CSSProperties | undefined {
  if (!d) return undefined;
  if (d.id === id) return { transform: `translate3d(0, ${d.dy}px, 0) scale(1.015)`, zIndex: 20 };
  const s = d.origin < d.target && idx > d.origin && idx <= d.target ? -d.step : d.origin > d.target && idx >= d.target && idx < d.origin ? d.step : 0;
  return { transform: `translate3d(0, ${s}px, 0)`, transition: "transform 180ms cubic-bezier(0.2, 0.9, 0.2, 1)" };
}

function rowClass(drag: ActiveDrag | null, dragged: boolean, sel: boolean, edit: boolean): string {
  const tone = dragged ? "node-dragging cursor-grabbing text-zinc-100" : sel || edit ? "lg-nav-active text-zinc-100" : "text-zinc-200 hover:bg-hover";
  return `group relative flex select-none items-center justify-between rounded-lg py-2 pl-4 pr-2.5 ${drag ? "" : "transition-colors"} ${tone}`;
}

function moveFocus(listEl: HTMLDivElement | null, dir: 1 | -1) {
  const btns = listEl ? [...listEl.querySelectorAll<HTMLButtonElement>("[data-node-btn]")] : [];
  if (!btns.length) return;
  const cur = btns.indexOf(document.activeElement as HTMLButtonElement);
  const el = btns[cur < 0 ? (dir > 0 ? 0 : btns.length - 1) : (cur + dir + btns.length) % btns.length];
  el?.focus();
  el?.scrollIntoView({ block: "nearest" });
}

export const NodeSwitcherPopover: React.FC<{
  id: string;
  open: boolean;
  anchor: HTMLElement | null;
  nodes: NodeConfig[];
  activeNodeId: string;
  isDemo: boolean;
  exitTags?: Record<string, string>;
  onSelectNode: (id: string) => void;
  onReorderNodes: (orderedIds: string[]) => void;
  onRenameNode: (id: string, name: string) => void;
  onRequestDelete: (node: { id: string; name: string }) => void;
  onClose: (refocus?: boolean) => void;
}> = ({ id, open, anchor, nodes, activeNodeId, isDemo, exitTags, onSelectNode, onReorderNodes, onRenameNode, onRequestDelete, onClose }) => {
  const popRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef(new Map<string, HTMLDivElement>());
  const latest = useRef(nodes);
  const cleanupRef = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);

  const [query, setQuery] = useState("");
  const [drag, setDrag] = useState<ActiveDrag | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  const showSearch = nodes.length >= 4;
  const searching = query.trim().length > 0;
  const canReorder = nodes.length > 1 && !searching;
  const visible = useMemo(() => filterNodes(nodes, query, exitTags), [nodes, query, exitTags]);
  const { mounted, phase } = useAnimatedPresence(open, 140);
  const place = useAnchoredPosition(anchor, mounted, {
    placement: "right",
    minWidth: 316,
    maxHeight: 460,
    contentHeight: Math.min(460, (showSearch ? 84 : 42) + nodes.length * 52 + 44),
  });

  useLayoutEffect(() => {
    latest.current = nodes;
    setDrag(null);
    setEditingId((p) => (p && nodes.some((n) => n.id === p) ? p : null));
    return () => cleanupRef.current?.();
  }, [nodes]);

  useEffect(() => {
    if (!open) {
      cleanupRef.current?.();
      setDrag(null);
      setEditingId(null);
      return;
    }
    setQuery("");
    setEditingId(null);
    const raf = window.requestAnimationFrame(() => {
      const el = itemRefs.current.get(activeNodeId);
      el?.scrollIntoView({ block: "nearest" });
      if (showSearch) searchRef.current?.focus({ preventScroll: true });
      else el?.querySelector<HTMLButtonElement>("[data-node-btn]")?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, activeNodeId, showSearch]);

  const st = useRef({ anchor, editingId, query, visible, onSelectNode, onClose });
  st.current = { anchor, editingId, query, visible, onSelectNode, onClose };

  useEffect(() => {
    if (!open) return;
    const ac = new AbortController();
    const s = { capture: true, signal: ac.signal };
    document.addEventListener(
      "pointerdown",
      (e) => !cleanupRef.current && !st.current.anchor?.contains(e.target as Node) && !popRef.current?.contains(e.target as Node) && st.current.onClose(false),
      s,
    );
    document.addEventListener(
      "keydown",
      (e) => {
        const c = st.current;
        if (isImeKey(e) || c.editingId !== null) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          if (c.query.trim()) {
            setQuery("");
            searchRef.current?.focus();
          } else c.onClose(true);
        } else if (!e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
          e.preventDefault();
          moveFocus(listRef.current, e.key === "ArrowDown" ? 1 : -1);
        } else if (e.key === "Enter" && document.activeElement === searchRef.current && c.visible[0]) {
          e.preventDefault();
          c.onSelectNode(c.visible[0].id);
          c.onClose(true);
        }
      },
      s,
    );
    return () => ac.abort();
  }, [open]);

  const startDrag = (e: React.PointerEvent<HTMLDivElement>, origin: number, nodeId: string) => {
    if (!canReorder || editingId !== null || e.button !== 0 || cleanupRef.current) return;
    if ((e.target as HTMLElement | null)?.closest("[data-node-action], input")) return;
    const listEl = listRef.current;
    if (!listEl) return;
    const lr = listEl.getBoundingClientRect();
    const s0 = listEl.scrollTop;
    const spans: VerticalSpan[] = [];
    for (const n of nodes) {
      const r = itemRefs.current.get(n.id)?.getBoundingClientRect();
      if (!r) return;
      spans.push({ top: r.top - lr.top + s0, bottom: r.bottom - lr.top + s0 });
    }
    const b = dragBounds(spans, origin);
    if (!b) return;
    const pid = e.pointerId;
    const y0 = e.clientY;
    let y = y0;
    let on = false;
    let tgt = origin;
    let raf: number | null = null;
    const prev = document.body.style.cursor;
    const ac = new AbortController();

    const sync = () => {
      const dy = Math.max(b.minDeltaY, Math.min(b.maxDeltaY, y - y0 + listEl.scrollTop - s0));
      tgt = resolveDropIndex(b.originCenter + dy, spans, origin);
      setDrag({ id: nodeId, origin, target: tgt, dy, step: b.stepY });
    };
    const tick = () => {
      raf = null;
      if (!on) return;
      const box = listEl.getBoundingClientRect();
      const step = y < box.top + 24 && listEl.scrollTop > 0 ? -6 : y > box.bottom - 24 && listEl.scrollTop + listEl.clientHeight < listEl.scrollHeight ? 6 : 0;
      if (!step) return;
      listEl.scrollTop += step;
      sync();
      raf = window.requestAnimationFrame(tick);
    };
    const finish = (commit: boolean) => {
      if (raf !== null) window.cancelAnimationFrame(raf);
      ac.abort();
      if (on) document.body.style.cursor = prev;
      cleanupRef.current = null;
      setDrag(null);
      if (on) {
        suppressClick.current = true;
        window.setTimeout(() => {
          suppressClick.current = false;
        }, 0);
      }
      if (on && commit && latest.current === nodes && tgt !== origin) onReorderNodes(moveItem(latest.current, origin, tgt).map((n) => n.id));
    };
    const sig = { signal: ac.signal };
    window.addEventListener(
      "pointermove",
      (ev) => {
        if (ev.pointerId !== pid) return;
        y = ev.clientY;
        if (!on) {
          if (Math.abs(y - y0) < 5) return;
          on = true;
          document.body.style.cursor = "grabbing";
        }
        sync();
        if (raf === null && listEl.scrollHeight > listEl.clientHeight) raf = window.requestAnimationFrame(tick);
      },
      sig,
    );
    window.addEventListener("pointerup", (ev) => ev.pointerId === pid && finish(true), sig);
    window.addEventListener("pointercancel", (ev) => ev.pointerId === pid && finish(false), sig);
    window.addEventListener("blur", () => finish(false), sig);
    window.addEventListener(
      "keydown",
      (ev) => {
        if (ev.key !== "Escape") return;
        ev.preventDefault();
        ev.stopPropagation();
        finish(false);
      },
      sig,
    );
    cleanupRef.current = () => finish(false);
  };

  const renderNodeRow = (n: NodeConfig, idx: number) => {
    const sel = !isDemo && n.id === activeNodeId;
    const dragged = drag?.id === n.id;
    const edit = editingId === n.id;
    const label = nodeLabel(n);
    const tag = exitTags?.[n.id];
    const hide = drag ? "" : "group-hover:hidden group-has-[:focus-visible]:hidden";
    return (
      <div
        key={n.id}
        ref={(el) => {
          if (el) itemRefs.current.set(n.id, el);
          else itemRefs.current.delete(n.id);
        }}
        style={dragStyle(drag, n.id, idx)}
        onPointerDown={(e) => startDrag(e, idx, n.id)}
        className={rowClass(drag, dragged, sel, edit)}
      >
        {canReorder && !edit && (
          <span
            title="上下拖拽排序（或 Alt+↑/↓）"
            className={`absolute left-0.5 touch-none text-zinc-500 transition-opacity ${dragged ? "cursor-grabbing text-emerald-400 opacity-90" : "cursor-grab opacity-0 group-hover:opacity-65"}`}
          >
            <GripVertical className="h-3.5 w-3.5" />
          </span>
        )}
        {edit ? (
          <NodeRenameEditor
            node={n}
            onCommit={(nid, name) => {
              setEditingId(null);
              onRenameNode(nid, name);
            }}
            onCancel={() => setEditingId(null)}
          />
        ) : (
          <>
            <button
              type="button"
              data-node-btn=""
              aria-current={sel ? "true" : undefined}
              aria-keyshortcuts={canReorder ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
              title={exitHint(tag)}
              onClick={() => {
                if (suppressClick.current) return;
                onSelectNode(n.id);
                onClose(true);
              }}
              onKeyDown={(e) => {
                if (!canReorder || !e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
                e.preventDefault();
                const to = idx + (e.key === "ArrowUp" ? -1 : 1);
                if (to >= 0 && to < nodes.length) onReorderNodes(moveItem(nodes, idx, to).map((x) => x.id));
              }}
              className="min-w-0 flex-1 cursor-pointer rounded-md text-left"
            >
              <span className="flex items-center gap-2 text-[13px] font-medium">
                <RegionMark flag={n.flag} />
                <span className="truncate" data-tip-overflow="">
                  {label}
                </span>
              </span>
              <span className="mt-0.5 block truncate pl-[34px] font-mono-num text-[11px] text-zinc-500" data-tip-overflow="">
                {n.host}
              </span>
            </button>
            <span className="flex shrink-0 items-center justify-end gap-1.5 pl-2">
              {tag && <ExitPill tag={tag} className={hide} />}
              {sel && <Check className={`h-3.5 w-3.5 shrink-0 text-emerald-400 ${hide}`} strokeWidth={2.5} />}
              <NodeActionBtns
                label={label}
                className={drag ? "hidden" : "hidden group-hover:flex group-has-[:focus-visible]:flex"}
                onEdit={() => setEditingId(n.id)}
                onDelete={() => {
                  onClose(false);
                  onRequestDelete({ id: n.id, name: cleanLabel(n.name) || label });
                }}
              />
            </span>
          </>
        )}
      </div>
    );
  };

  if (!mounted || !place) return null;

  return createPortal(
    <div
      ref={popRef}
      id={id}
      role="dialog"
      aria-label="切换 VPS 节点"
      inert={!open}
      data-state={phase === "entered" ? "open" : "closed"}
      data-side={place.side}
      className="float-surface float-menu float-motion fixed z-[70] flex flex-col overflow-hidden rounded-2xl"
      style={{ top: place.top, left: place.left, width: place.width, maxHeight: place.maxHeight }}
    >
      <div className="shrink-0 border-b border-hairline px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] font-semibold text-zinc-300">切换 VPS 节点</span>
          <span className="font-mono-num text-[11px] text-zinc-500">{searching ? `${visible.length} / ${nodes.length} 台` : `共 ${nodes.length} 台`}</span>
        </div>
        {showSearch && (
          <div className="ui-field mt-2 flex h-8 items-center gap-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
            <input
              ref={searchRef}
              type="text"
              value={query}
              aria-label="搜索 VPS 节点"
              placeholder="搜索名称、地区或 IP…"
              onChange={(e) => setQuery(e.target.value)}
              className="h-full min-w-0 flex-1 bg-transparent text-[12px] text-zinc-100 outline-none placeholder:text-zinc-500 focus-visible:outline-none"
            />
            {query && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => {
                  setQuery("");
                  searchRef.current?.focus();
                }}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-zinc-400 hover:bg-hover hover:text-zinc-100"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        )}
      </div>

      <div ref={listRef} className="relative min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain p-1.5">
        {visible.length === 0 ? <div className="px-3 py-6 text-center text-[12px] text-zinc-500">未找到匹配的 VPS 节点</div> : visible.map(renderNodeRow)}
      </div>

      {canReorder && <div className="shrink-0 border-t border-hairline px-3 py-1.5 text-[11px] text-zinc-500">上下拖拽或 Alt+↑/↓ 排序 · 首位为启动默认</div>}
    </div>,
    document.body,
  );
};
