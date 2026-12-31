import type React from "react";
import type { RefObject } from "react";
import { UpdateBanner } from "./UpdateBanner";
import { WindowControls } from "./WindowControls";
import type { UpdateStage } from "../hooks/useUpdater";
import type { GitHubReleaseInfo } from "../types/telemetry";

const SearchGlyph: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.3-4.3" />
  </svg>
);

interface CockpitHeaderProps {
  title: string;
  headerRef?: RefObject<HTMLElement | null>;
  onDragMouseDown: (e: React.MouseEvent<HTMLElement>) => void;
  onDoubleClick: (e: React.MouseEvent<HTMLElement>) => void;
  demoTag: boolean;
  hostless: boolean;
  isHostView: boolean;
  nodeLabel?: string;
  badge?: React.ReactNode;
  toolbarSlot: (el: HTMLDivElement | null) => void;
  hasToolbarSlot: boolean;
  onOpenPalette: () => void;
  stage: UpdateStage;
  releaseInfo: GitHubReleaseInfo | null;
  progressPct: number;
  totalBytes: number;
  onOpenOverlay: () => void;
  framelessWindow: boolean;
}

/** 主窗口标题栏：页面标题、宿主信息、命令面板入口、更新横幅与窗口按钮。 */
export const CockpitHeader: React.FC<CockpitHeaderProps> = ({
  title,
  headerRef,
  onDragMouseDown,
  onDoubleClick,
  demoTag,
  hostless,
  isHostView,
  nodeLabel,
  badge,
  toolbarSlot,
  hasToolbarSlot,
  onOpenPalette,
  stage,
  releaseInfo,
  progressPct,
  totalBytes,
  onOpenOverlay,
  framelessWindow,
}) => (
  // biome-ignore lint/a11y/noStaticElementInteractions: 窗口拖拽区只响应鼠标，键盘没有对应操作
  <header
    ref={headerRef}
    data-tauri-drag-region
    onMouseDown={onDragMouseDown}
    onDoubleClick={onDoubleClick}
    className="cockpit-header titlebar-drag grid h-[60px] shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 pl-6 pr-4"
  >
    <div className="pointer-events-none flex min-w-0 items-center gap-2.5">
      <h1 className="shrink-0 whitespace-nowrap text-[20px] font-semibold leading-[26px] tracking-[-0.02em] text-[var(--ink-primary)]">{title}</h1>
      {demoTag && <span className="inline-flex h-[22px] shrink-0 items-center rounded-full bg-fill px-2 text-[12px] text-zinc-400">演示数据</span>}
      {isHostView && !hostless && (
        <>
          <span className="min-w-0 truncate text-[13px] text-zinc-500" data-tip-overflow="" title={nodeLabel}>
            {nodeLabel}
          </span>
          {badge}
        </>
      )}
    </div>
    {hasToolbarSlot ? <div ref={toolbarSlot} className="flex min-w-0 items-center gap-2 pl-2" /> : <span aria-hidden />}

    <div data-no-drag className="titlebar-nodrag flex items-center gap-2">
      <button
        type="button"
        onClick={onOpenPalette}
        title="搜索页面与操作（⌘K）"
        aria-label="打开命令面板"
        className="inline-flex h-8 shrink-0 items-center gap-2 rounded-full border border-hairline bg-fill px-3 text-[12px] text-[var(--ink-muted)] transition-colors hover:bg-hover hover:text-[var(--ink-secondary)]"
      >
        <SearchGlyph className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">搜索</span>
        <kbd className="hidden font-mono-num text-[11px] md:inline">⌘K</kbd>
      </button>
      <UpdateBanner stage={stage} releaseInfo={releaseInfo} progressPct={progressPct} totalBytes={totalBytes} onOpenOverlay={onOpenOverlay} />
      {framelessWindow && (
        <>
          <span aria-hidden className="mx-1 h-4 w-px bg-hairline" />
          <WindowControls />
        </>
      )}
    </div>
  </header>
);
