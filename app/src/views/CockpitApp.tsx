import brandIcon from "../../src-tauri/icons/128x128.png";
import type React from "react";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Minimize2 } from "lucide-react";
import { ALL_ITEMS, DIAGNOSTICS, PROXY_NAV, SETTINGS, VPS_NAV, type NavItem } from "../components/navigation";
import {
  HOST_ONLY,
  MODES,
  MODE_KEY,
  discardsProxyDraft,
  isPage,
  proxyPage,
  switchWorkspace,
  workspaceFor,
  type NavKey,
  type WorkspaceMode,
} from "../lib/workspace";
import { SegmentedControl } from "../components/ui/Controls";
import { useTelemetry } from "../hooks/useTelemetry";
import { useUpdater } from "../hooks/useUpdater";
import { useExitSnapshot } from "../hooks/useExitProfile";
import { useEngineStatus } from "../hooks/useEngine";
import { useScrollFade } from "../hooks/useScrollFade";
import { normalizeMode } from "../lib/engine";
import { StatusBadge } from "../components/StatusBadge";
import { QrModal } from "../components/QrModal";
import { ConfirmModal, useAnimatedPresence } from "../components/AnimatedModal";
import { UpdateBanner } from "../components/UpdateBanner";
import { WindowControls } from "../components/WindowControls";
import { WelcomeCard } from "../components/WelcomeCard";
import { cleanLabel } from "../lib/display";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { useDeepLinkImport } from "../hooks/useDeepLinkImport";
import { summarizeAudit } from "../lib/diagnostic";
import { reportError } from "../lib/report";

const NodeRailList = lazy(() => import("../components/NodeRailList").then((m) => ({ default: m.NodeRailList })));
const AddNodeModal = lazy(() => import("../components/AddNodeModal").then((m) => ({ default: m.AddNodeModal })));
const AppUpdateView = lazy(() => import("../components/AppUpdateView").then((m) => ({ default: m.AppUpdateView })));
const LiquidTooltipLayer = lazy(() => import("../components/LiquidTooltipLayer").then((m) => ({ default: m.LiquidTooltipLayer })));

const loadNetworkTab = () => import("./NetworkTab");
const loadUsersTab = () => import("./UsersTab");
const loadAuditTab = () => import("./AuditTab");
const loadShieldTab = () => import("./ShieldTab");
const loadIpCareTab = () => import("./IpCareTab");
const loadWifiDoctorTab = () => import("./WifiDoctorTab");
const loadSettingsTab = () => import("./SettingsTab");
const loadProxyTab = () => import("./ProxyTab");
const loadOverviewTab = () => import("./OverviewTab");
const NetworkTab = lazy(() => loadNetworkTab().then((m) => ({ default: m.NetworkTab })));
const UsersTab = lazy(() => loadUsersTab().then((m) => ({ default: m.UsersTab })));
const AuditTab = lazy(() => loadAuditTab().then((m) => ({ default: m.AuditTab })));
const ShieldTab = lazy(() => loadShieldTab().then((m) => ({ default: m.ShieldTab })));
const IpCareTab = lazy(() => loadIpCareTab().then((m) => ({ default: m.IpCareTab })));
const WifiDoctorTab = lazy(() => loadWifiDoctorTab().then((m) => ({ default: m.WifiDoctorTab })));
const SettingsTab = lazy(() => loadSettingsTab().then((m) => ({ default: m.SettingsTab })));
const ProxyTab = lazy(() => loadProxyTab().then((m) => ({ default: m.ProxyTab })));
const OverviewTab = lazy(() => loadOverviewTab().then((m) => ({ default: m.OverviewTab })));
function startPage(): NavKey {
  const key = new URLSearchParams(window.location.search).get("tab");
  return isPage(key) && key !== "compose" ? key : "proxy";
}

function startMode(): WorkspaceMode {
  const params = new URLSearchParams(window.location.search);
  try {
    return workspaceFor(startPage(), params.get("workspace") ?? localStorage.getItem(MODE_KEY));
  } catch {
    return workspaceFor(startPage(), null);
  }
}

export const CockpitApp: React.FC = () => {
  const [nav, setPage] = useState<NavKey>(startPage);
  const [workspace, setWorkspace] = useState<WorkspaceMode>(startMode);
  const vpsWorkspace = workspace === "vps";
  const proxyView = proxyPage(nav);
  const dirtyDraft = useRef(false);
  const [leaveFor, setLeaveFor] = useState<{ page: NavKey; mode?: WorkspaceMode } | null>(null);
  const recordDraft = useCallback((dirty: boolean) => {
    dirtyDraft.current = dirty;
  }, []);
  const setNav = useCallback((key: NavKey) => {
    if (discardsProxyDraft(dirtyDraft.current, key)) {
      setLeaveFor({ page: key });
      return;
    }
    setWorkspace((prev) => workspaceFor(key, prev));
    setPage(key);
  }, []);
  const switchMode = (mode: WorkspaceMode) => {
    const nextPage = switchWorkspace(mode, nav);
    if (discardsProxyDraft(dirtyDraft.current, nextPage) && nextPage !== nav) {
      setLeaveFor({ page: nextPage, mode });
      return;
    }
    setWorkspace(mode);
    setPage(nextPage);
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch (err) {
      reportError("workspace.persist-mode")(err);
    }
  };
  const [addModalOpen, setAddModalOpenRaw] = useState(false);
  const [addModalLoaded, setAddModalLoaded] = useState(false);
  const setAddModalOpen = useCallback((open: boolean) => {
    if (open) setAddModalLoaded(true);
    setAddModalOpenRaw(open);
  }, []);
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null);
  const [qrState, setQrState] = useState<{ title: string; url: string } | null>(null);
  const [pendingDeleteNode, setPendingDeleteNode] = useState<{ id: string; name: string } | null>(null);
  const [cachedToast, setCachedToast] = useState<string>("");

  const handleDragMouseDown = useCallback((e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0 || e.detail >= 2 || !isTauriRuntime()) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, textarea, select, a, [data-no-drag]")) return;
    e.preventDefault();
    getCurrentWindow().startDragging().catch(reportError("window.drag"));
  }, []);

  const handleTitlebarDoubleClick = useCallback((e: React.MouseEvent<HTMLElement>) => {
    if (!isTauriRuntime()) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, textarea, select, a, [data-no-drag]")) return;
    getCurrentWindow().toggleMaximize().catch(reportError("window.toggle-maximize"));
  }, []);

  const {
    nodes,
    activeNode,
    isDemo,
    platformInfo,
    snapshot,
    settings,
    aiProbes,
    leakResult,
    auditReport,
    carrierQuality,
    wifiReport,
    prevWifiReport,
    wifiProgress,
    lastWifiFix,
    ipCareState,
    intelKeysStatus,
    history24h,
    isProbing,
    isProbingCarriers,
    isAuditing,
    isRunningIpCare,
    isRunningWifiDiag,
    isRunningWifiFix,
    toast,
    showToast,
    selectNode,
    addNode,
    removeNode,
    reorderNodes,
    renameNode,
    loadHistory24h,
    runFullProbe,
    runCarrierProbe,
    runAudit,
    runIpCare,
    saveIntelKeys,
    runWifiDiag,
    runWifiSafeFix,
    saveSettings,
  } = useTelemetry();
  const auditSummary = summarizeAudit(auditReport);

  const latestIpCare = ipCareState?.latest ?? null;
  const ipCareAlertLevel: "high" | "watch" | null = latestIpCare
    ? latestIpCare.riskLevel === "high" || latestIpCare.googleRadar.status === "cn_locked" || latestIpCare.dnsblListed > 0
      ? "high"
      : latestIpCare.riskLevel === "watch" || latestIpCare.googleRadar.status === "drifted"
        ? "watch"
        : null
    : null;

  const updater = useUpdater(settings?.autoCheckUpdates === true);
  const toastPresence = useAnimatedPresence(Boolean(toast), 180);

  useEffect(() => {
    if (toast) setCachedToast(toast);
  }, [toast]);

  const live = snapshot?.subscription ?? null;
  const hostless = nodes.length === 0 && Boolean(live);
  const exit = useExitSnapshot();
  const exitIp = exit?.overseas?.ip ?? null;
  const aiIp = exit?.aiExit?.ip ?? null;
  const exitTags = useMemo(() => {
    const tags: Record<string, string> = {};
    for (const n of nodes) {
      if (n.host === exitIp) tags[n.id] = "出口";
      else if (n.host === aiIp) tags[n.id] = "AI 出口";
    }
    return tags;
  }, [nodes, exitIp, aiIp]);
  const followedIp = useRef<string | null>(null);
  const scrollRef = useScrollFade<HTMLDivElement>();
  useEffect(() => {
    if (!vpsWorkspace || !exitIp || followedIp.current === exitIp) return;
    const hit = nodes.find((n) => n.host === exitIp);
    if (!hit) return;
    followedIp.current = exitIp;
    if (hit.id !== activeNode.id) selectNode(hit.id);
  }, [vpsWorkspace, exitIp, nodes, activeNode.id, selectNode]);
  const vpsItems = hostless || nodes.length === 0 ? [] : VPS_NAV;
  const engine = useEngineStatus();
  const engineOn = engine.phase === "running";
  const isDirectMode = engineOn && normalizeMode(engine.mode) === "direct";
  const pageTitle = ALL_ITEMS.find((i) => i.id === nav)?.label ?? "导出配置";
  // biome-ignore lint/correctness/useExhaustiveDependencies: 切换页面或工作区时滚回顶部
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [nav, workspace, scrollRef]);
  useEffect(() => {
    if (hostless && HOST_ONLY.has(nav) && nav !== "overview") setPage("overview");
  }, [nav, hostless]);

  const deepLink = useDeepLinkImport();
  useEffect(() => {
    if (deepLink.pending) setNav("profiles");
  }, [deepLink.pending, setNav]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    subscribeEvent<string>("cockpit://navigate-tab", (tab) => {
      if (!active) return;
      if (isPage(tab) && tab !== "compose") setNav(tab);
    })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(reportError("nav.listen"));
    return () => {
      active = false;
      unlisten?.();
    };
  }, [setNav]);

  const renderNavItem = (item: NavItem) => {
    const Icon = item.icon;
    const active = nav === item.id;
    const showAuditScore = item.id === "audit" && auditSummary.score !== null;
    const auditAllPass = auditSummary.passed === auditSummary.checked;
    const showUpdateDot = item.id === "settings" && (updater.stage === "available" || updater.stage === "downloading" || updater.stage === "installing");
    const showIpCareAlertDot = item.id === "ipcare" && ipCareAlertLevel !== null;
    return (
      <button
        type="button"
        key={item.id}
        onClick={() => setNav(item.id)}
        aria-current={active ? "page" : undefined}
        className={`flex h-[var(--rail-row)] w-full items-center justify-between rounded-[10px] px-3 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-sky-500/50 ${
          active ? "lg-nav-active font-medium text-zinc-100" : "text-zinc-200 hover:bg-hover"
        }`}
      >
        <span className="flex min-w-0 items-center gap-3">
          <Icon className={`h-[17px] w-[17px] shrink-0 ${active ? "text-zinc-100" : "text-zinc-400"}`} />
          <span className="truncate">{item.label}</span>
        </span>
        {showAuditScore && (
          <span
            className={`shrink-0 whitespace-nowrap rounded-full px-1.5 font-mono-num text-[11px] font-semibold leading-[18px] ${
              auditAllPass ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-300"
            }`}
          >
            {auditSummary.score}
          </span>
        )}
        {showIpCareAlertDot && (
          <span
            title={ipCareAlertLevel === "high" ? "检测到 IP 高危或地区异常" : "检测到 IP 纯净度或区域波动"}
            className={`h-2 w-2 shrink-0 rounded-full ${ipCareAlertLevel === "high" ? "bg-rose-400" : "bg-amber-400"}`}
          />
        )}
        {item.id === "proxy" && engineOn && (
          <span
            title={isDirectMode ? "直连中 · 不经代理" : "代理运行中"}
            className={`h-2 w-2 shrink-0 rounded-full ${isDirectMode ? "bg-amber-400" : "bg-emerald-400"}`}
          />
        )}
        {showUpdateDot && <span title={`发现新版本 v${updater.releaseInfo?.latestVersion ?? ""}`} className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />}
      </button>
    );
  };

  return (
    <div data-workspace={workspace} className="cockpit-shell flex h-screen w-screen overflow-hidden">
      <aside className="cockpit-rail flex w-[var(--rail-w)] shrink-0 flex-col overflow-hidden">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: 窗口拖拽区只响应鼠标，键盘没有对应操作 */}
        <div
          data-tauri-drag-region
          onMouseDown={handleDragMouseDown}
          onDoubleClick={handleTitlebarDoubleClick}
          className={`titlebar-drag flex shrink-0 items-center justify-between gap-2 px-4 ${
            platformInfo.framelessWindow ? "h-[60px]" : "pt-[var(--rail-brand-pt)] pb-3.5"
          }`}
        >
          <div className="pointer-events-none flex min-w-0 items-center gap-2.5">
            <img src={brandIcon} alt="" className="h-8 w-8 shrink-0 rounded-[9px] shadow-sm" />
            <div className="truncate text-[16px] font-semibold tracking-[-0.02em] text-zinc-100">Clearpath</div>
          </div>
        </div>
        <div className="workspace-switch shrink-0 px-4">
          <SegmentedControl label="工作区" value={workspace} options={MODES} onChange={switchMode} />
        </div>
        <nav aria-label="主导航" className="flex min-h-0 flex-1 flex-col">
          <div className="rail-scroll flex min-h-0 flex-1 flex-col gap-[var(--rail-gap)] overflow-y-auto px-3 pb-4">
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
                <div className="rail-group">
                  <div className="-mx-3">
                    <Suspense fallback={null}>
                      <NodeRailList
                        nodes={nodes}
                        activeNode={activeNode}
                        isDemo={isDemo}
                        hostless={hostless}
                        exitTags={exitTags}
                        onSelectNode={selectNode}
                        onReorderNodes={reorderNodes}
                        onRenameNode={renameNode}
                        onRequestAdd={() => setAddModalOpen(true)}
                        onRequestDelete={setPendingDeleteNode}
                      />
                    </Suspense>
                  </div>
                </div>
                {vpsItems.length > 0 && (
                  <div className="rail-group">
                    <h2>主机运维</h2>
                    {vpsItems.map(renderNavItem)}
                  </div>
                )}
              </>
            )}
          </div>
          <div className="rail-group shrink-0 px-3 pb-4">
            <hr className="mx-3 mb-2 h-px border-0 bg-hairline" />
            {renderNavItem(SETTINGS)}
            {isTauriRuntime() && (
              <button
                type="button"
                onClick={() => api.collapseToTray().catch(() => showToast("暂时无法收起窗口"))}
                className="flex h-[var(--rail-row)] w-full items-center gap-3 rounded-[10px] px-3 text-[13px] text-zinc-300 transition-colors hover:bg-hover"
              >
                <Minimize2 className="h-[17px] w-[17px] shrink-0 text-zinc-400" />
                <span className="truncate">{platformInfo.supportsTrayTitle ? "收起至状态栏" : "收起至托盘"}</span>
              </button>
            )}
          </div>
        </nav>
      </aside>

      <main className="relative flex min-w-0 flex-1 flex-col">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: 窗口拖拽区只响应鼠标，键盘没有对应操作 */}
        <header
          data-tauri-drag-region
          onMouseDown={handleDragMouseDown}
          onDoubleClick={handleTitlebarDoubleClick}
          className="cockpit-header titlebar-drag flex h-[60px] shrink-0 items-center justify-between pl-6 pr-4"
        >
          <div className="pointer-events-none flex min-w-0 items-center gap-3">
            <h1 className="shrink-0 whitespace-nowrap text-[20px] font-semibold tracking-[-0.02em] text-zinc-100">{pageTitle}</h1>
            {!isTauriRuntime() && !HOST_ONLY.has(nav) && <span className="text-[12px] text-zinc-500">演示数据</span>}
            {HOST_ONLY.has(nav) && (
              <>
                <span className="min-w-0 truncate text-[13px] text-zinc-500">{cleanLabel(activeNode.name)}</span>
                <StatusBadge
                  status={snapshot?.healthStatus ?? "demo"}
                  label={
                    isDemo ? "演示数据" : snapshot?.healthStatus === "optimal" ? "链路极佳" : snapshot?.healthStatus === "degraded" ? "轻微波动" : "需要关注"
                  }
                />
              </>
            )}
          </div>
          {proxyView && <div ref={setToolbarSlot} className="flex min-w-0 flex-1 items-center gap-2 pl-4" />}

          <div data-no-drag className="titlebar-nodrag flex items-center gap-2">
            <UpdateBanner
              stage={updater.stage}
              releaseInfo={updater.releaseInfo}
              progressPct={updater.progressPct}
              totalBytes={updater.totalBytes}
              onOpenOverlay={updater.openOverlay}
            />
            {platformInfo.framelessWindow && (
              <>
                <span aria-hidden className="mx-1 h-4 w-px bg-hairline" />
                <WindowControls />
              </>
            )}
          </div>
        </header>

        <div ref={scrollRef} className="cockpit-scroll flex-1 overflow-y-auto px-6 pb-6 pt-2">
          <Suspense
            fallback={
              <div role="status" className="page-loading">
                正在加载…
              </div>
            }
          >
            {proxyView && (
              <ProxyTab
                view={proxyView}
                pro
                onNavigate={setNav}
                onDraftChange={recordDraft}
                toolbarSlot={toolbarSlot}
                snapshot={snapshot}
                live={live}
                isProbing={isProbing}
                onProbe={runFullProbe}
                onToast={showToast}
                pendingImport={deepLink.pending}
                onPendingImportTaken={deepLink.clear}
              />
            )}
            {nav === "overview" && (hostless || nodes.length === 0) && (
              <WelcomeCard onImport={() => setNav("profiles")} onAddHost={() => setAddModalOpen(true)} />
            )}
            {nav === "overview" && !hostless && nodes.length > 0 && (
              <OverviewTab
                node={activeNode}
                snapshot={snapshot}
                ipCareReport={latestIpCare}
                onOpenIpCare={() => setNav("ipcare")}
                onOpenSubDistribute={() => setNav("users")}
              />
            )}
            {nav === "network" && (
              <NetworkTab
                node={activeNode}
                snapshot={snapshot}
                history24h={history24h}
                aiProbes={aiProbes}
                carrierQuality={carrierQuality}
                isProbing={isProbing}
                isProbingCarriers={isProbingCarriers}
                onRunProbe={runFullProbe}
                onProbeCarriers={runCarrierProbe}
                onLoadHistory24h={loadHistory24h}
              />
            )}
            {nav === "wifi" && (
              <WifiDoctorTab
                platformInfo={platformInfo}
                report={wifiReport}
                prevReport={prevWifiReport}
                progress={wifiProgress}
                lastFix={lastWifiFix}
                snapshot={snapshot}
                isRunningDiag={isRunningWifiDiag}
                isRunningFix={isRunningWifiFix}
                onRunDiag={runWifiDiag}
                onRunSafeFix={runWifiSafeFix}
                onToast={showToast}
              />
            )}
            {nav === "users" && (
              <UsersTab
                key={activeNode.id}
                node={activeNode}
                clients={snapshot?.clients ?? []}
                onShowQr={(title, url) => setQrState({ title, url })}
                onOpenProfiles={() => setNav("profiles")}
                onToast={showToast}
              />
            )}
            {nav === "audit" && (
              <AuditTab
                node={activeNode}
                snapshot={snapshot}
                report={auditReport}
                wifiReport={wifiReport}
                ipCareReport={latestIpCare}
                isAuditing={isAuditing}
                onRunAudit={runAudit}
                onToast={showToast}
              />
            )}
            {nav === "shield" && (
              <ShieldTab
                shield={snapshot?.localShield ?? null}
                leakResult={leakResult}
                nodeHost={isDemo ? null : activeNode.host}
                onOpenConfig={() => setNav("config")}
              />
            )}
            {nav === "ipcare" && (
              <IpCareTab
                node={activeNode}
                state={ipCareState}
                intelKeysStatus={intelKeysStatus}
                isRunning={isRunningIpCare}
                onRunCheck={runIpCare}
                onOpenSettings={() => setNav("settings")}
                onToast={showToast}
              />
            )}
            {nav === "settings" && (
              <SettingsTab
                pro
                platformInfo={platformInfo}
                settings={settings}
                intelKeysStatus={intelKeysStatus}
                onSaveSettings={saveSettings}
                onSaveIntelKeys={saveIntelKeys}
                updateStage={updater.stage}
                releaseInfo={updater.releaseInfo}
                progressPct={updater.progressPct}
                totalBytes={updater.totalBytes}
                downloadedBytes={updater.downloadedBytes}
                bytesPerSec={updater.bytesPerSec}
                stageDetail={updater.stageDetail}
                updateError={updater.errorMsg}
                onCheckUpdate={() => updater.checkForUpdates(false)}
                onInstallUpdate={updater.installUpdate}
                onOpenUpdateOverlay={updater.openOverlay}
                onNavigate={setNav}
                onToast={showToast}
              />
            )}
          </Suspense>
        </div>
        {toastPresence.mounted && (
          <div className="pointer-events-none absolute inset-x-0 bottom-6 z-40 flex justify-center px-6">
            <div
              role="status"
              data-state={toastPresence.phase === "entered" ? "open" : "closed"}
              className="toast-motion liquid-toast inline-flex max-w-full items-center gap-2 rounded-full px-4 py-2 text-[12px] font-medium text-emerald-200"
            >
              <span className="truncate">{toast ?? cachedToast}</span>
            </div>
          </div>
        )}
      </main>

      {addModalLoaded && (
        <Suspense fallback={null}>
          <AddNodeModal
            open={addModalOpen}
            inboxDir={settings?.inboxDir ?? "~/.local/share/clearpath/inbox"}
            platform={platformInfo.os}
            onClose={() => setAddModalOpen(false)}
            onOpenProfiles={() => {
              setAddModalOpen(false);
              setNav("profiles");
            }}
            onSubmit={async (payload) => {
              await addNode(payload);
            }}
          />
        </Suspense>
      )}

      <ConfirmModal
        open={leaveFor !== null}
        title="放弃未保存的配置？"
        message="前往其他页面会丢失这次修改。取消后可以返回代理配置继续编辑。"
        confirmLabel="放弃并离开"
        danger
        onConfirm={() => {
          dirtyDraft.current = false;
          if (leaveFor) {
            if (leaveFor.mode) switchMode(leaveFor.mode);
            else setNav(leaveFor.page);
          }
        }}
        onClose={() => setLeaveFor(null)}
      />

      <QrModal title={qrState?.title ?? ""} url={qrState?.url ?? null} onClose={() => setQrState(null)} />

      <ConfirmModal
        open={Boolean(pendingDeleteNode)}
        title="移除节点"
        message={pendingDeleteNode ? `确定移除节点「${pendingDeleteNode.name}」并清理本地凭据？` : ""}
        confirmLabel="移除节点"
        danger
        onConfirm={() => {
          if (pendingDeleteNode) {
            removeNode(pendingDeleteNode.id);
          }
        }}
        onClose={() => setPendingDeleteNode(null)}
      />

      <Suspense fallback={null}>
        {updater.overlayOpen && (
          <AppUpdateView
            onDragMouseDown={handleDragMouseDown}
            stage={updater.stage}
            releaseInfo={updater.releaseInfo}
            progressPct={updater.progressPct}
            downloadedBytes={updater.downloadedBytes}
            totalBytes={updater.totalBytes}
            bytesPerSec={updater.bytesPerSec}
            stageDetail={updater.stageDetail}
            errorMsg={updater.errorMsg}
            previewMode={updater.previewMode}
            onMinimize={updater.closeOverlay}
            onInstall={updater.installUpdate}
            onRetry={updater.retryUpdate}
            onDismissError={updater.dismissError}
          />
        )}
        <LiquidTooltipLayer />
      </Suspense>
    </div>
  );
};
