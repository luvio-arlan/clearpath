import React, { useEffect, useRef, useState } from "react";
import { GripVertical, Plus, Trash2 } from "lucide-react";
import type { NodeConfig } from "../types/telemetry";
import { moveItem, resolveDropIndex, type VerticalSpan } from "../lib/nodeOrder";

interface NodeRailListProps {
  nodes: NodeConfig[];
  activeNode: NodeConfig;
  isDemo: boolean;
  onSelectNode: (id: string) => void;
  onReorderNodes: (orderedIds: string[]) => void;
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
const EDGE_SCROLL_PX = 24;

export const NodeRailList: React.FC<NodeRailListProps> = ({
  nodes,
  activeNode,
  isDemo,
  onSelectNode,
  onReorderNodes,
  onRequestAdd,
  onRequestDelete,
}) => {
  const listRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef(new Map<string, HTMLDivElement>());
  const suppressClickRef = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const [drag, setDrag] = useState<ActiveDrag | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  const canReorder = nodes.length > 1;

  const commitKeyboardMove = (fromIndex: number, delta: -1 | 1) => {
    const toIndex = fromIndex + delta;
    if (toIndex < 0 || toIndex >= nodes.length) return;
    const reordered = moveItem(nodes, fromIndex, toIndex);
    onReorderNodes(reordered.map((item) => item.id));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>, originIndex: number, id: string) => {
    suppressClickRef.current = false;
    if (!canReorder || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button")) return;

    const listEl = listRef.current;
    if (!listEl) return;

    cleanupRef.current?.();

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
      window.removeEventListener("pointercancel", onCancel);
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
      if (wasStarted) {
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
        if (commit && finalTarget !== originIndex) {
          const next = moveItem(nodes, originIndex, finalTarget);
          onReorderNodes(next.map((item) => item.id));
        }
      }
    };

    const onPointerMove = (ev: PointerEvent) => {
      lastClientY = ev.clientY;
      if (!started) {
        if (Math.abs(ev.clientY - startClientY) < DRAG_THRESHOLD_PX) return;
        started = true;
        suppressClickRef.current = true;
        document.body.style.cursor = "grabbing";
      }
      syncDragFrame();
      if (scrollRafId === null && listEl.scrollHeight > listEl.clientHeight) {
        scrollRafId = window.requestAnimationFrame(tickAutoScroll);
      }
    };

    const onPointerUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        finish(false);
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onCancel);
    window.addEventListener("keydown", onKeyDown);
    cleanupRef.current = cleanup;
  };

  return (
    <div className="px-3 py-2">
      <div className="mb-1.5 flex items-center justify-between px-1.5">
        <span
          title={canReorder ? "上下拖拽可调整节点顺序，首位将作为启动默认节点" : undefined}
          className="text-[10.5px] font-medium uppercase tracking-wider text-zinc-500"
        >
          VPS 节点
        </span>
        <button
          onClick={onRequestAdd}
          title="接入新节点"
          aria-label="接入新节点"
          className="rounded-md p-1 text-zinc-400 transition hover:bg-white/10 hover:text-emerald-300"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      <div ref={listRef} className="relative max-h-56 space-y-1 overflow-y-auto py-0.5 pr-0.5">
        {nodes.length === 0 ? (
          <div className="rounded-xl border border-sky-500/25 bg-sky-500/[0.08] px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-sky-200">
              <span>{activeNode.flag}</span>
              <span className="truncate">{activeNode.city}</span>
            </div>
            <div className="mt-0.5 text-[10.5px] text-sky-300/75">演示节点</div>
          </div>
        ) : (
          nodes.map((n, idx) => {
            const selected = !isDemo && n.id === activeNode.id;
            const isDragged = drag?.id === n.id;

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
                role="button"
                tabIndex={0}
                aria-pressed={selected}
                aria-roledescription={canReorder ? "可拖拽排序节点" : undefined}
                style={itemStyle}
                onPointerDown={(e) => handlePointerDown(e, idx, n.id)}
                onClick={() => {
                  if (suppressClickRef.current) return;
                  onSelectNode(n.id);
                }}
                onKeyDown={(e) => {
                  if (canReorder && e.altKey && e.key === "ArrowUp") {
                    e.preventDefault();
                    commitKeyboardMove(idx, -1);
                    return;
                  }
                  if (canReorder && e.altKey && e.key === "ArrowDown") {
                    e.preventDefault();
                    commitKeyboardMove(idx, 1);
                    return;
                  }
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectNode(n.id);
                  }
                }}
                className={`group relative flex select-none items-center justify-between rounded-xl px-2 py-2 ${
                  drag ? "" : "transition"
                } ${
                  isDragged
                    ? "node-dragging cursor-grabbing border border-emerald-500/45 text-zinc-100"
                    : selected
                      ? "cursor-pointer border border-emerald-500/30 bg-emerald-500/[0.11] text-zinc-100"
                      : "cursor-pointer border border-transparent text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200"
                }`}
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  {canReorder && (
                    <span
                      title="上下拖拽排序（或 Alt+↑/↓）"
                      className={`shrink-0 text-zinc-500 transition-opacity ${
                        isDragged
                          ? "cursor-grabbing opacity-85 text-emerald-400"
                          : "cursor-grab opacity-25 group-hover:opacity-75"
                      }`}
                    >
                      <GripVertical className="h-3.5 w-3.5" />
                    </span>
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[12px] font-medium">
                      <span>{n.flag}</span>
                      <span className="truncate">{n.city}</span>
                    </div>
                    <div className="mt-0.5 truncate font-mono-num text-[10.5px] text-zinc-500">
                      {n.host}
                    </div>
                  </div>
                </div>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onRequestDelete({ id: n.id, name: n.name });
                  }}
                  title="移除节点"
                  aria-label={`移除节点 ${n.name}`}
                  className={`shrink-0 rounded-md p-1 text-zinc-600 transition hover:bg-rose-500/15 hover:text-rose-300 ${
                    drag ? "pointer-events-none opacity-0" : "opacity-0 group-hover:opacity-100"
                  }`}
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
