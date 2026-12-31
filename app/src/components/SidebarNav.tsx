import brandIcon from "../../src-tauri/icons/128x128.png";
import type React from "react";
import { Suspense, lazy, memo } from "react";
import { DIAGNOSTICS, PROXY_NAV, SETTINGS, VPS_NAV, type NavItem } from "./navigation";
import { NavRailItem } from "./NavRailItem";
import { SegmentedControl } from "./ui/Controls";
import { MODES, type NavKey, type WorkspaceMode } from "../lib/workspace";
import { api, isTauriRuntime } from "../lib/tauri";
import type { NodeConfig, PlatformInfo } from "../types/telemetry";

const NodeRailList = lazy(() => import("./NodeRailList").then((m) => ({ default: m.NodeRailList })));

const MinimizeGlyph: React.FC<{ className?: string }> = ({ className }) => (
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
    <path d="M8 3v3a2 2 0 0 1-2 2H3" />
    <path d="M21 8h-3a2 2 0 0 1-2-2V3" />
    <path d="M3 16h3a2 2 0 0 1 2 2v3" />
    <path d="M16 21v-3a2 2 0 0 1 2-2h3" />
  </svg>
);

interface SidebarNavProps {
  workspace: WorkspaceMode;
  onSwitchMode: (mode: WorkspaceMode) => void;
  platformInfo: PlatformInfo;
  railRef: React.RefObject<HTMLDivElement | null>;
  nav: NavKey;
  onNavigate: (page: NavKey) => void;
  vpsWorkspace: boolean;
  hostless: boolean;
  nodes: NodeConfig[];
  activeNode: NodeConfig;
  isDemo: boolean;
  exitTags: Record<string, string>;
  onSelectNode: (id: string) => Promise<void> | void;
  onReorderNodes: (ids: string[]) => Promise<void> | void;
  onRenameNode: (id: string, name: string) => Promise<void> | void;
  onRequestAdd: () => void;
  onRequestDelete: (node: { id: string; name: string }) => void;
  auditScore: number | null;
  auditAllPass: boolean;
  ipCareAlertLevel: "high" | "watch" | null;
  engineOn: boolean;
  proxyWarning: boolean;
  proxyLabel: string;
  proxyTitle: string;
  onDragMouseDown: (e: React.MouseEvent<HTMLElement>) => void;
  onTitlebarDoubleClick: (e: React.MouseEvent<HTMLElement>) => void;
  onToast: (msg: string) => void;
}

/** 左侧导航栏：工作区切换、页面入口与 VPS 节点列表；与页面数据区分离，避免高频遥测刷新整条侧栏重绘。 */
export const SidebarNav = memo(function SidebarNav(props: SidebarNavProps) {
  const {
    workspace,
    onSwitchMode,
    platformInfo,
    railRef,
    nav,
    onNavigate,
    vpsWorkspace,
    hostless,
    nodes,
    activeNode,
    isDemo,
    exitTags,
    onSelectNode,
    onReorderNodes,
    onRenameNode,
    onRequestAdd,
    onRequestDelete,
    auditScore,
    auditAllPass,
    ipCareAlertLevel,
    engineOn,
    proxyWarning,
    proxyLabel,
    proxyTitle,
    onDragMouseDown,
    onTitlebarDoubleClick,
    onToast,
  } = props;

  const renderNavItem = (item: NavItem) => (
    <NavRailItem
      key={item.id}
      item={item}
      active={nav === item.id}
      onNavigate={onNavigate}
      auditScore={auditScore}
      auditAllPass={auditAllPass}
      ipCareAlertLevel={ipCareAlertLevel}
      engineOn={engineOn}
      proxyWarning={proxyWarning}
      proxyLabel={proxyLabel}
      proxyTitle={proxyTitle}
    />
  );
  const vpsItems = hostless ? VPS_NAV.filter((item) => item.id === "overview") : VPS_NAV;

  return (
    <aside className="cockpit-rail flex w-[var(--rail-w)] shrink-0 flex-col overflow-hidden">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 窗口拖拽区只响应鼠标，键盘没有对应操作 */}
      <div
        data-tauri-drag-region
        onMouseDown={onDragMouseDown}
        onDoubleClick={onTitlebarDoubleClick}
        className={`titlebar-drag shrink-0 px-4 ${
          platformInfo.framelessWindow ? "flex h-[60px] items-center justify-between" : "flex items-center justify-between pb-3.5"
        }`}
        style={platformInfo.framelessWindow ? undefined : { paddingTop: "var(--rail-brand-pt)" }}
      >
        <div className="pointer-events-none flex min-w-0 items-center gap-2.5">
          <img src={brandIcon} alt="" className="h-7 w-7 shrink-0 rounded-[8px] shadow-[var(--shadow-control)]" />
          <div className="truncate text-[15px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">Clearpath</div>
        </div>
      </div>
      <div className="workspace-switch shrink-0 px-3">
        <SegmentedControl label="工作区" value={workspace} options={MODES} onChange={onSwitchMode} />
      </div>
      <nav aria-label="主导航" className="flex min-h-0 flex-1 flex-col">
        <div ref={railRef} className="rail-scroll flex min-h-0 flex-1 flex-col gap-[var(--rail-gap)] overflow-y-auto px-3 pb-4">
          {!vpsWorkspace ? (
            <>
              <div className="rail-group">
                <h2>代理与订阅</h2>
                {PROXY_NAV.map(renderNavItem)}
              </div>
              <div className="rail-group">
                <h2>本机诊断</h2>
                {DIAGNOSTICS.map(renderNavItem)}
              </div>
            </>
          ) : (
            <>
              {!hostless && (
                <div className="rail-group">
                  <Suspense fallback={null}>
                    <NodeRailList
                      nodes={nodes}
                      activeNode={activeNode}
                      isDemo={isDemo}
                      exitTags={exitTags}
                      onSelectNode={onSelectNode}
                      onReorderNodes={onReorderNodes}
                      onRenameNode={onRenameNode}
                      onRequestAdd={onRequestAdd}
                      onRequestDelete={onRequestDelete}
                    />
                  </Suspense>
                </div>
              )}
              <div className="rail-group">
                <h2>主机运维</h2>
                {vpsItems.map(renderNavItem)}
              </div>
            </>
          )}
        </div>
        <div className="rail-group shrink-0 px-3 pb-4">
          <hr className="mx-3 mb-2 h-px border-0 bg-hairline" />
          {renderNavItem(SETTINGS)}
          {isTauriRuntime() && (
            <button
              type="button"
              onClick={() => api.collapseToTray().catch(() => onToast("暂时无法收起窗口"))}
              className="flex h-[var(--rail-row)] w-full items-center gap-3 rounded-[10px] px-3 text-[13px] text-zinc-300 transition-colors hover:bg-hover"
            >
              <MinimizeGlyph className="h-[17px] w-[17px] shrink-0 text-zinc-400" />
              <span className="truncate">{platformInfo.supportsTrayTitle ? "收起至状态栏" : "收起至托盘"}</span>
            </button>
          )}
        </div>
      </nav>
    </aside>
  );
});
