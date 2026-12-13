import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, GripVertical, Pencil, Plus, Trash2, X } from "lucide-react";
import { RegionMark } from "./ui/RegionMark";
import type { NodeConfig } from "../types/telemetry";
import { cleanLabel } from "../lib/display";
import { moveItem, normalizeNodeName, resolveDropIndex, type VerticalSpan } from "../lib/nodeOrder";

interface NodeRailListProps {
  nodes: NodeConfig[];
  activeNode: NodeConfig;
  isDemo: boolean;
  hostless?: boolean;
  /** 代理当前出口落在哪台 VPS：节点 id → 「出口」/「AI 出口」 */
  exitTags?: Record<string, string>;
  onSelectNode: (id: string) => void;
  onReorderNodes: (orderedIds: string[]) => void;
  onRenameNode: (id: string, name: string) => void;
  onRequestAdd: () => void;
  onRequestDelete: (node: { id: string; name: string }) => void;
}

interface ActiveDrag {
  id: string;
  originIndex: number;
  targetIndex: number;
  deltaY: number;
  stepY: number;
}

const DRAG_THRESHOLD_PX = 5;
// 标签由出口识别自动给出，不可手动编辑：换线路在「代理」页，AI 分流在「规则」页。
const EXIT_TAG_HINT: Record<string, string> = {
  出口: "自动识别：本机代理当前出口 IP 落在这台 VPS（在「代理」页切换线路即可改变）",
  "AI 出口": "自动识别：AI 流量出口 IP 落在这台 VPS（由「规则」页的 AI 分流决定）",
};
const EDGE_SCROLL_PX = 24;

export const NodeRailList: React.FC<NodeRailListProps> = ({
  nodes,
  activeNode,
  isDemo,
  hostless,
  exitTags,
  onSelectNode,
  onReorderNodes,
  onRenameNode,
  onRequestAdd,
  onRequestDelete,
}) => {
  const listRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef(new Map<string, HTMLDivElement>());
  const latestNodes = useRef(nodes);
  const cleanupRef = useRef<(() => void) | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const doneRef = useRef(false);
  const [drag, setDrag] = useState<ActiveDrag | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  useLayoutEffect(() => {
    latestNodes.current = nodes;
    setDrag(null);
    setEditingId((prev) => (prev && nodes.some((n) => n.id === prev) ? prev : null));
    return () => cleanupRef.current?.();
  }, [nodes]);

  useEffect(() => {
    if (!editingId) return;
    const el = inputRef.current;
    if (el) {
      el.focus();
      el.select();
    }
  }, [editingId]);

  const startEdit = (n: NodeConfig) => {
    cleanupRef.current?.();
    setDrag(null);
    doneRef.current = false;
    setEditingId(n.id);
    setDraft(cleanLabel(n.city) || n.city);
  };

  const cancelEdit = () => {
    doneRef.current = true;
    setEditingId(null);
  };

  const commitEdit = (n: NodeConfig) => {
    if (doneRef.current) return;
    doneRef.current = true;
    const next = normalizeNodeName(draft);
    const current = (cleanLabel(n.city) || n.city).trim();
    setEditingId(null);
    if (next && next !== current) {
      onRenameNode(n.id, next);
    }
  };

  const canReorder = nodes.length > 1;

  const commitKeyboardMove = (fromIndex: number, delta: -1 | 1) => {
    const toIndex = fromIndex + delta;
    if (toIndex < 0 || toIndex >= nodes.length) return;
    const reordered = moveItem(nodes, fromIndex, toIndex);
    onReorderNodes(reordered.map((item) => item.id));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>, originIndex: number, id: string) => {
    if (!canReorder || editingId !== null || e.button !== 0 || cleanupRef.current) return;
    const pointerId = e.pointerId;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input")) return;

    const listEl = listRef.current;
    if (!listEl) return;

    const listRect = listEl.getBoundingClientRect();
    const startScrollTop = listEl.scrollTop;
    const spans: VerticalSpan[] = [];
    for (const node of nodes) {
      const el = itemRefs.current.get(node.id);
      if (!el) return;
      const r = el.getBoundingClientRect();
      spans.push({
        top: r.top - listRect.top + startScrollTop,
        bottom: r.bottom - listRect.top + startScrollTop,
      });
    }

    const originSpan = spans[originIndex];
    const stepY =
      originIndex + 1 < spans.length
        ? spans[originIndex + 1].top - originSpan.top
        : originIndex > 0
          ? originSpan.top - spans[originIndex - 1].top
          : originSpan.bottom - originSpan.top + 4;
    const minDeltaY = spans[0].top - originSpan.top - 4;
    const maxDeltaY = spans[spans.length - 1].bottom - originSpan.bottom + 4;
    const originCenter = (originSpan.top + originSpan.bottom) / 2;

    const startClientY = e.clientY;
    let lastClientY = e.clientY;
    let started = false;
    let currentTarget = originIndex;
    let scrollRafId: number | null = null;
    const previousCursor = document.body.style.cursor;

    const syncDragFrame = () => {
      const scrollDelta = listEl.scrollTop - startScrollTop;
      const rawDeltaY = lastClientY - startClientY + scrollDelta;
      const deltaY = Math.max(minDeltaY, Math.min(maxDeltaY, rawDeltaY));
      currentTarget = resolveDropIndex(originCenter + deltaY, spans, originIndex);
      setDrag({ id, originIndex, targetIndex: currentTarget, deltaY, stepY });
    };

    const tickAutoScroll = () => {
      scrollRafId = null;
      if (!started) return;
      const bounds = listEl.getBoundingClientRect();
      let scrollStep = 0;
      if (lastClientY < bounds.top + EDGE_SCROLL_PX && listEl.scrollTop > 0) {
        scrollStep = -6;
      } else if (
        lastClientY > bounds.bottom - EDGE_SCROLL_PX &&
        listEl.scrollTop + listEl.clientHeight < listEl.scrollHeight
      ) {
        scrollStep = 6;
      }
      if (scrollStep !== 0) {
        listEl.scrollTop += scrollStep;
        syncDragFrame();
        scrollRafId = window.requestAnimationFrame(tickAutoScroll);
      }
    };

    const cleanup = () => {
      if (scrollRafId !== null) {
        window.cancelAnimationFrame(scrollRafId);
        scrollRafId = null;
      }
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("blur", onCancel);
      window.removeEventListener("keydown", onKeyDown);
      if (started) {
        document.body.style.cursor = previousCursor;
      }
      cleanupRef.current = null;
    };

    const finish = (commit: boolean) => {
      const wasStarted = started;
      const finalTarget = currentTarget;
      cleanup();
      setDrag(null);
      if (wasStarted && commit && latestNodes.current === nodes && finalTarget !== originIndex) {
        const next = moveItem(latestNodes.current, originIndex, finalTarget);
        onReorderNodes(next.map((item) => item.id));
      }
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      lastClientY = ev.clientY;
      if (!started) {
        if (Math.abs(ev.clientY - startClientY) < DRAG_THRESHOLD_PX) return;
        started = true;
        document.body.style.cursor = "grabbing";
      }
      syncDragFrame();
      if (scrollRafId === null && listEl.scrollHeight > listEl.clientHeight) {
        scrollRafId = window.requestAnimationFrame(tickAutoScroll);
      }
    };

    const onPointerUp = (ev: PointerEvent) => { if (ev.pointerId === pointerId) finish(true); };
    const onPointerCancel = (ev: PointerEvent) => { if (ev.pointerId === pointerId) finish(false); };
    const onCancel = () => finish(false);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        finish(false);
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("blur", onCancel);
    window.addEventListener("keydown", onKeyDown);
    cleanupRef.current = cleanup;
  };

  return (
    <div className="shrink-0 px-3 pt-1">
      <div className="mb-1.5 flex h-6 items-center justify-between pl-3 pr-1">
        <span
          title={canReorder ? "上下拖拽可调整节点顺序，首位将作为启动默认节点" : undefined}
          className="text-[11px] font-semibold text-zinc-500"
        >
          VPS 节点
        </span>
        {!hostless && (
          <button
            onClick={onRequestAdd}
            title="接入新节点"
            aria-label="接入新节点"
            className="flex h-6 w-6 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-hover hover:text-zinc-100"
          >
            <Plus className="h-4 w-4" />
          </button>
        )}
      </div>

      <div ref={listRef} className="relative max-h-60 space-y-1 overflow-y-auto py-0.5">
        {hostless ? (
          <button
            type="button"
            onClick={onRequestAdd}
            className="flex h-[var(--rail-row)] w-full items-center gap-3 rounded-[10px] border border-dashed border-hairline px-3 text-[13px] text-zinc-400 transition-colors hover:bg-hover hover:text-zinc-100"
          >
            <Plus className="h-[17px] w-[17px] shrink-0" />
            <span className="truncate">接入自有 VPS</span>
          </button>
        ) : nodes.length === 0 ? (
          <div className="lg-nav-active rounded-[12px] px-3 py-[var(--rail-node-py)]">
            <div className="flex items-center gap-2 text-[13px] font-medium text-zinc-100">
              <RegionMark flag={activeNode.flag} />
              <span className="truncate">{activeNode.city}</span>
            </div>
            <div className="mt-0.5 truncate pl-[34px] text-[11px] text-sky-400">演示节点</div>
          </div>
        ) : (
          nodes.map((n, idx) => {
            const selected = !isDemo && n.id === activeNode.id;
            const isDragged = drag?.id === n.id;
            const isEditing = editingId === n.id;
            const label = cleanLabel(n.city) || n.city;

            let shiftY = 0;
            if (drag && !isDragged) {
              if (drag.originIndex < drag.targetIndex && idx > drag.originIndex && idx <= drag.targetIndex) {
                shiftY = -drag.stepY;
              } else if (drag.originIndex > drag.targetIndex && idx >= drag.targetIndex && idx < drag.originIndex) {
                shiftY = drag.stepY;
              }
            }

            const itemStyle: React.CSSProperties | undefined = drag
              ? isDragged
                ? {
                    transform: `translate3d(0, ${drag.deltaY}px, 0) scale(1.015)`,
                    zIndex: 20,
                  }
                : {
                    transform: `translate3d(0, ${shiftY}px, 0)`,
                    transition: "transform 180ms cubic-bezier(0.2, 0.9, 0.2, 1)",
                  }
              : undefined;

            return (
              <div
                key={n.id}
                ref={(el) => {
                  if (el) itemRefs.current.set(n.id, el);
                  else itemRefs.current.delete(n.id);
                }}
                style={itemStyle}
                onPointerDown={(e) => handlePointerDown(e, idx, n.id)}
                className={`group relative flex select-none items-center justify-between rounded-[12px] px-3 py-[var(--rail-node-py)] ${
                  drag ? "" : "transition"
                } ${
                  isDragged
                    ? "node-dragging cursor-grabbing text-zinc-100"
                    : selected || isEditing
                      ? "lg-nav-active cursor-pointer text-zinc-100"
                      : "cursor-pointer text-zinc-200 hover:bg-hover"
                }`}
              >
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  {canReorder && !isEditing && (
                    <span
                      title="上下拖拽排序（或 Alt+↑/↓）"
                      className={`absolute -left-0.5 shrink-0 touch-none text-zinc-500 transition-opacity ${
                        isDragged
                          ? "cursor-grabbing opacity-85 text-emerald-400"
                          : "cursor-grab opacity-0 group-hover:opacity-60"
                      }`}
                    >
                      <GripVertical className="h-3.5 w-3.5" />
                    </span>
                  )}
                  {isEditing ? (
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <RegionMark flag={n.flag} />
                        <input
                          ref={inputRef}
                          type="text"
                          value={draft}
                          maxLength={64}
                          aria-label="修改节点名称"
                          onChange={(e) => setDraft(e.target.value)}
                          onBlur={() => commitEdit(n)}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing) return;
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitEdit(n);
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              e.stopPropagation();
                              cancelEdit();
                            }
                          }}
                          className="h-[20px] min-w-0 flex-1 rounded-md border border-emerald-500/50 bg-well px-1.5 text-[13px] font-medium leading-[18px] text-zinc-100 outline-none"
                        />
                      </div>
                      <span className="mt-1 block truncate pl-[34px] font-mono-num text-[11px] text-zinc-500">
                        {n.host}
                      </span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      aria-pressed={selected}
                      aria-keyshortcuts={canReorder ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
                      title={exitTags?.[n.id] ? EXIT_TAG_HINT[exitTags[n.id]] : undefined}
                      onClick={() => onSelectNode(n.id)}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        startEdit(n);
                      }}
                      onKeyDown={(e) => {
                        if (!canReorder || !e.altKey || !["ArrowUp", "ArrowDown"].includes(e.key)) return;
                        e.preventDefault();
                        commitKeyboardMove(idx, e.key === "ArrowUp" ? -1 : 1);
                      }}
                      className="min-w-0 flex-1 cursor-pointer rounded-md text-left focus-visible:outline-2 focus-visible:outline-emerald-500"
                    >
                      <span className="flex items-center gap-2 text-[13px] font-medium">
                        <RegionMark flag={n.flag} />
                        <span className="truncate">{label}</span>
                      </span>
                      <span className="mt-1 block truncate pl-[34px] font-mono-num text-[11px] text-zinc-500">
                        {n.host}
                      </span>
                    </button>
                  )}
                </div>
                {isEditing ? (
                  <span className="flex shrink-0 items-center gap-0.5 pl-1">
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => commitEdit(n)}
                      title="保存名称"
                      aria-label="保存名称"
                      className="rounded-full p-1 text-emerald-400 transition hover:bg-emerald-500/15"
                    >
                      <Check className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={cancelEdit}
                      title="取消重命名"
                      aria-label="取消重命名"
                      className="rounded-full p-1 text-zinc-400 transition hover:bg-hover hover:text-zinc-200"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ) : (
                  <span className="flex shrink-0 items-center justify-end pl-1.5">
                    {exitTags?.[n.id] ? (
                      <span
                        title={EXIT_TAG_HINT[exitTags[n.id]] ?? undefined}
                        className={`whitespace-nowrap rounded-full bg-emerald-500/15 px-1.5 text-[11px] font-medium leading-[18px] text-emerald-300 ${
                          drag ? "" : "group-hover:hidden group-has-[:focus-visible]:hidden"
                        }`}
                      >
                        {exitTags[n.id]}
                      </span>
                    ) : (
                      selected && (
                        <span
                          aria-hidden
                          className={`h-1.5 w-1.5 rounded-full bg-emerald-400 ${drag ? "" : "group-hover:hidden group-has-[:focus-visible]:hidden"}`}
                        />
                      )
                    )}
                    <span className={`items-center gap-0.5 ${drag ? "hidden" : "hidden group-hover:flex group-has-[:focus-visible]:flex"}`}>
                      <button
                        type="button"
                        onClick={() => startEdit(n)}
                        title="重命名节点"
                        aria-label={`重命名节点 ${label}`}
                        className="rounded-full p-1 text-zinc-500 transition hover:bg-hover hover:text-zinc-200 focus-visible:outline-2 focus-visible:outline-emerald-500"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onRequestDelete({ id: n.id, name: cleanLabel(n.name) || label })}
                        title="移除节点"
                        aria-label={`移除节点 ${label}`}
                        className="rounded-full p-1 text-zinc-500 transition hover:bg-rose-500/15 hover:text-rose-400 focus-visible:outline-2 focus-visible:outline-rose-500"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </span>
                  </span>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
