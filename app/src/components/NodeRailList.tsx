import type React from "react";
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Plus } from "lucide-react";
import { RegionMark } from "./ui/RegionMark";
import { ExitPill, NodeActionBtns, NodeRenameEditor, NodeSwitcherPopover, exitHint, nodeLabel } from "./NodeSwitcherPopover";
import type { NodeConfig } from "../types/telemetry";
import { cleanLabel } from "../lib/display";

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
  const popoverId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [editingSingle, setEditingSingle] = useState(false);

  const multi = nodes.length > 1;
  const singleNode = nodes.length === 1 ? nodes[0] : null;
  const displayNode = useMemo(() => nodes.find((n) => n.id === activeNode.id) ?? activeNode, [nodes, activeNode]);

  useLayoutEffect(() => {
    if (nodes.length <= 1) setOpen(false);
    if (nodes.length !== 1) setEditingSingle(false);
  }, [nodes.length]);

  const closePopover = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  }, []);

  const activeLabel = nodeLabel(displayNode);
  const activeExitTag = !isDemo ? exitTags?.[displayNode.id] : undefined;

  return (
    <div className="shrink-0 px-3 pt-1">
      <div className="mb-1.5 flex h-6 items-center justify-between pl-3 pr-1">
        <span className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-500">
          <span>VPS 节点</span>
          {!hostless && multi && (
            <span className="rounded-full bg-fill px-1.5 font-mono-num text-[11px] font-medium leading-[17px] text-zinc-400">{nodes.length}</span>
          )}
        </span>
        {!hostless && (
          <button
            type="button"
            onClick={onRequestAdd}
            title="接入新节点"
            aria-label="接入新节点"
            className="flex h-6 w-6 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-hover hover:text-zinc-100"
          >
            <Plus className="h-4 w-4" />
          </button>
        )}
      </div>

      <div className="py-0.5">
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
        ) : singleNode ? (
          <div className="group relative flex items-center justify-between rounded-[12px] border border-hairline bg-well px-3 py-[var(--rail-node-py)] hover:bg-hover">
            {editingSingle ? (
              <NodeRenameEditor
                node={singleNode}
                onCommit={(id, name) => {
                  setEditingSingle(false);
                  onRenameNode(id, name);
                }}
                onCancel={() => setEditingSingle(false)}
              />
            ) : (
              <>
                <button
                  type="button"
                  title={exitHint(exitTags?.[singleNode.id])}
                  onClick={() => onSelectNode(singleNode.id)}
                  onDoubleClick={() => setEditingSingle(true)}
                  className="min-w-0 flex-1 text-left"
                >
                  <span className="flex items-center gap-2 text-[13px] font-medium text-zinc-100">
                    <RegionMark flag={singleNode.flag} />
                    <span className="truncate" data-tip-overflow="">
                      {nodeLabel(singleNode)}
                    </span>
                  </span>
                  <span className="mt-1 block truncate pl-[34px] font-mono-num text-[11px] text-zinc-500" data-tip-overflow="">
                    {singleNode.host}
                  </span>
                </button>
                <span className="flex shrink-0 items-center justify-end pl-1.5">
                  {exitTags?.[singleNode.id] && (
                    <ExitPill tag={exitTags[singleNode.id] ?? ""} className="group-hover:hidden group-has-[:focus-visible]:hidden" />
                  )}
                  <NodeActionBtns
                    label={nodeLabel(singleNode)}
                    className="hidden group-hover:flex group-has-[:focus-visible]:flex"
                    onEdit={() => setEditingSingle(true)}
                    onDelete={() => onRequestDelete({ id: singleNode.id, name: cleanLabel(singleNode.name) || nodeLabel(singleNode) })}
                  />
                </span>
              </>
            )}
          </div>
        ) : (
          <button
            ref={triggerRef}
            type="button"
            aria-label={`切换 VPS 节点，当前 ${activeLabel}`}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls={open ? popoverId : undefined}
            data-open={open || undefined}
            title={exitHint(activeExitTag)}
            onClick={() => (open ? closePopover(false) : setOpen(true))}
            onKeyDown={(e) => {
              if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                e.preventDefault();
                setOpen(true);
              }
            }}
            className="ui-select flex w-full items-center justify-between gap-1.5 rounded-[12px] px-3 py-[var(--rail-node-py)] text-left"
          >
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <RegionMark flag={displayNode.flag} />
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-zinc-100" data-tip-overflow="">
                  {activeLabel}
                </span>
                {activeExitTag && <ExitPill tag={activeExitTag} />}
              </span>
              <span className="mt-1 block truncate pl-[34px] font-mono-num text-[11px] text-zinc-500" data-tip-overflow="">
                {displayNode.host}
              </span>
            </span>
            <ChevronDown className="ui-select-chevron h-3.5 w-3.5 shrink-0 text-zinc-500" />
          </button>
        )}
      </div>

      {multi && (
        <NodeSwitcherPopover
          id={popoverId}
          open={open}
          anchor={triggerRef.current}
          nodes={nodes}
          activeNodeId={displayNode.id}
          isDemo={isDemo}
          exitTags={exitTags}
          onSelectNode={onSelectNode}
          onReorderNodes={onReorderNodes}
          onRenameNode={onRenameNode}
          onRequestDelete={onRequestDelete}
          onClose={closePopover}
        />
      )}
    </div>
  );
};
