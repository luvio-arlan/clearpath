import type React from "react";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ALL_ITEMS, DIAGNOSTICS, PROXY_NAV, VPS_NAV } from "../components/navigation";
import { HOST_ONLY, MODE_KEY, discardsProxyDraft, isPage, proxyPage, switchWorkspace, workspaceFor, type NavKey, type WorkspaceMode } from "../lib/workspace";
import { useTelemetry } from "../hooks/useTelemetry";
import { useUpdater } from "../hooks/useUpdater";
import { useExitSnapshot } from "../hooks/useExitProfile";
import { areLinesBusy } from "../hooks/useLines";
import { isEngineBusy, useEngineStatus } from "../hooks/useEngine";
import { useScrollFade } from "../hooks/useScrollFade";
import { normalizeMode } from "../lib/engine";
import { AppConfirmDialogs, type LeaveTarget } from "../components/AppConfirmDialogs";
import { ToastLayer } from "../components/ToastLayer";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { CockpitHeader } from "../components/CockpitHeader";
import { StatusBadge } from "../components/StatusBadge";
import { SidebarNav } from "../components/SidebarNav";
import { pageCommand } from "../lib/commands";
import { usePaletteActions } from "../hooks/usePaletteActions";
import { useAppShortcuts } from "../hooks/useAppShortcuts";
import { WelcomeCard } from "../components/WelcomeCard";
import { cleanLabel } from "../lib/display";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { useDeepLinkImport } from "../hooks/useDeepLinkImport";
import { ipCareAlertLevel as readIpCareAlertLevel, summarizeAudit } from "../lib/diagnosticSummary";
import { reportError } from "../lib/report";

const AddNodeModal = lazy(() => import("../components/AddNodeModal").then((m) => ({ default: m.AddNodeModal })));
const AppUpdateView = lazy(() => import("../components/AppUpdateView").then((m) => ({ default: m.AppUpdateView })));
const CommandPalette = lazy(() => import("../components/CommandPalette").then((m) => ({ default: m.CommandPalette })));
const ShortcutHelp = lazy(() => import("../components/ShortcutHelp").then((m) => ({ default: m.ShortcutHelp })));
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

function startLocation(): { page: NavKey; workspace: WorkspaceMode } {
  const params = new URLSearchParams(window.location.search);
  const key = params.get("tab");
  let preference = params.get("workspace");
  try {
    preference ??= localStorage.getItem(MODE_KEY);
  } catch (err) {
    reportError("workspace.read-mode")(err);
  }
  const page = isPage(key) && key !== "compose" ? key : preference === "vps" ? "overview" : "proxy";
  return { page, workspace: workspaceFor(page, preference) };
}

const interactiveTarget = (e: React.MouseEvent<HTMLElement>): boolean => {
  const target = e.target as HTMLElement | null;
  return Boolean(target?.closest("button, input, textarea, select, a, [data-no-drag]"));
};

const handleDragMouseDown = (e: React.MouseEvent<HTMLElement>) => {
  if (e.button !== 0 || e.detail >= 2 || !isTauriRuntime() || interactiveTarget(e)) return;
  e.preventDefault();
  getCurrentWindow().startDragging().catch(reportError("window.drag"));
};

const handleTitlebarDoubleClick = (e: React.MouseEvent<HTMLElement>) => {
  if (!isTauriRuntime() || interactiveTarget(e)) return;
  getCurrentWindow().toggleMaximize().catch(reportError("window.toggle-maximize"));
};

export const CockpitApp: React.FC = () => {
  const [{ page, workspace }, setLocation] = useState(startLocation);
  const vpsWorkspace = workspace === "vps";
  const proxyView = proxyPage(page);
  const dirtyDraft = useRef(false);
  const [leaveFor, setLeaveFor] = useState<LeaveTarget | null>(null);
  const recordDraft = useCallback((dirty: boolean) => {
    dirtyDraft.current = dirty;
  }, []);
  const setNav = useCallback((key: NavKey) => {
    if (discardsProxyDraft(dirtyDraft.current, key)) {
      setLeaveFor({ page: key });
      return;
    }
    setLocation((prev) => ({ page: key, workspace: workspaceFor(key, prev.workspace) }));
  }, []);
  const switchMode = useCallback(
    (mode: WorkspaceMode) => {
      const nextPage = switchWorkspace(mode, page);
      if (discardsProxyDraft(dirtyDraft.current, nextPage) && nextPage !== page) {
        setLeaveFor({ page: nextPage, mode });
        return;
      }
      setLocation({ workspace: mode, page: nextPage });
      try {
        localStorage.setItem(MODE_KEY, mode);
      } catch (err) {
        reportError("workspace.persist-mode")(err);
      }
    },
    [page],
  );
  const [addModalOpen, setAddModalOpenRaw] = useState(false);
  const [addModalLoaded, setAddModalLoaded] = useState(false);
  const setAddModalOpen = useCallback((open: boolean) => {
    if (open) setAddModalLoaded(true);
    setAddModalOpenRaw(open);
  }, []);
  const openAddModal = useCallback(() => setAddModalOpen(true), [setAddModalOpen]);
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null);
  const [pendingDeleteNode, setPendingDeleteNode] = useState<{ id: string; name: string } | null>(null);

  const {
    nodes,
    nodesLoading,
    hasPendingJobs,
    activeNode,
    isDemo,
    platformInfo,
    snapshot,
    snapshots,
    settings,
    theme,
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
  } = useTelemetry({ deferSnapshot: Boolean(proxyView) || page === "settings" });
  const confirmLeave = useCallback(() => {
    dirtyDraft.current = false;
    if (!leaveFor) return;
    if (leaveFor.mode) switchMode(leaveFor.mode);
    else setNav(leaveFor.page);
  }, [leaveFor, setNav, switchMode]);
  const closeLeave = useCallback(() => setLeaveFor(null), []);
  const confirmDeleteNode = useCallback(() => {
    if (pendingDeleteNode) void removeNode(pendingDeleteNode.id);
  }, [pendingDeleteNode, removeNode]);
  const closeDeleteNode = useCallback(() => setPendingDeleteNode(null), []);
  const auditSummary = useMemo(() => summarizeAudit(auditReport), [auditReport]);

  const latestIpCare = ipCareState?.latest ?? null;
  const ipCareAlertLevel = readIpCareAlertLevel(latestIpCare);

  const hostless = nodes.length === 0;
  const nav = hostless && HOST_ONLY.has(page) ? "overview" : page;
  const updater = useUpdater(settings?.autoCheckUpdates === true, dirtyDraft);
  const visiblePages = useMemo<NavKey[]>(
    () => (vpsWorkspace ? (hostless ? VPS_NAV.filter((item) => item.id === "overview") : VPS_NAV) : [...PROXY_NAV, ...DIAGNOSTICS]).map((item) => item.id),
    [hostless, vpsWorkspace],
  );
  const palettePages = useMemo(
    () =>
      ALL_ITEMS.filter((item) => !hostless || !HOST_ONLY.has(item.id) || item.id === "overview")
        .map((item) => pageCommand(item.id, item.label, visiblePages))
        .sort((a, b) => Number(visiblePages.includes(b.id)) - Number(visiblePages.includes(a.id))),
    [hostless, visiblePages],
  );
  const [dialog, setDialog] = useState<{ kind: "palette" | "help"; open: boolean } | null>(null);
  const openPalette = useCallback(() => setDialog({ kind: "palette", open: true }), []);
  const closeDialog = useCallback(() => setDialog((prev) => prev && { ...prev, open: false }), []);
  const actions = usePaletteActions({
    theme,
    onNavigate: setNav,
    onSaveSettings: saveSettings,
    onProbe: runFullProbe,
    onCheckUpdate: updater.checkInOverlay,
    onToast: showToast,
    pages: palettePages,
  });
  useAppShortcuts({
    pages: visiblePages,
    onNavigate: setNav,
    onOpenPalette: openPalette,
    onOpenSettings: () => setNav("settings"),
    onToggleWorkspace: () => switchMode(vpsWorkspace ? "proxy" : "vps"),
    onShowHelp: () => setDialog({ kind: "help", open: true }),
  });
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
  const scrollRef = useScrollFade<HTMLDivElement>();
  const railRef = useScrollFade<HTMLDivElement>();
  const engine = useEngineStatus();
  const engineOn = engine.phase === "running";
  const isDirectMode = engineOn && normalizeMode(engine.mode) === "direct";
  const proxyWarning = isDirectMode || (!engine.tunEnabled && !engine.systemProxy) || !!engine.lastError;
  const pageTitle = ALL_ITEMS.find((i) => i.id === nav)?.label ?? "导出配置";
  const proxyTitle = engine.lastError
    ? "代理异常 · 请检查系统代理"
    : isDirectMode
      ? "直连中 · 不经代理"
      : !engine.tunEnabled && !engine.systemProxy
        ? "仅代理端口 · 系统未接管"
        : "代理运行中";
  const proxyLabel = engine.lastError ? "代理异常" : isDirectMode ? "直连" : !engine.tunEnabled && !engine.systemProxy ? "仅端口" : "运行中";
  // biome-ignore lint/correctness/useExhaustiveDependencies: 切换页面或工作区时滚回顶部
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [nav, workspace, scrollRef]);

  const deepLink = useDeepLinkImport();
  const idleTab = useRef<NavKey | null>(null);
  useLayoutEffect(() => {
    const busy = isProbing || isProbingCarriers || isAuditing || isRunningIpCare || isRunningWifiDiag || isRunningWifiFix;
    const dialogOpen = addModalOpen || pendingDeleteNode || leaveFor || dialog?.open || deepLink.pending || updater.overlayOpen;
    const updating = updater.stage === "downloading" || updater.stage === "installing";
    idleTab.current = !busy && !dialogOpen && !updating && (page === "proxy" || page === "overview") ? page : null;
  });
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const unlisten = subscribeEvent<number>("cockpit://prepare-idle", (ticket) => {
      const tab = idleTab.current;
      if (!active || !tab || dirtyDraft.current || hasPendingJobs() || isEngineBusy() || areLinesBusy()) return;
      const live = (el: Element) => !el.closest('[role="dialog"][inert][data-state="closed"]');
      if (Array.from(document.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"],[aria-busy="true"]')).some(live)) return;
      if (
        Array.from(document.querySelectorAll<HTMLInputElement>("input, textarea")).some(
          (el) => live(el) && el.value && el.type !== "checkbox" && el.type !== "range",
        )
      )
        return;
      void api.approveIdleRelease(ticket, tab).catch(reportError("window.idle"));
    });
    return () => {
      active = false;
      void unlisten.then((fn) => fn()).catch(reportError("window.idle-unlisten"));
    };
  }, [hasPendingJobs]);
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

  return (
    <div data-workspace={workspace} className="cockpit-shell flex h-screen w-screen overflow-hidden">
      <SidebarNav
        workspace={workspace}
        onSwitchMode={switchMode}
        platformInfo={platformInfo}
        railRef={railRef}
        nav={nav}
        onNavigate={setNav}
        vpsWorkspace={vpsWorkspace}
        hostless={hostless}
        nodes={nodes}
        activeNode={activeNode}
        isDemo={isDemo}
        exitTags={exitTags}
        onSelectNode={selectNode}
        onReorderNodes={reorderNodes}
        onRenameNode={renameNode}
        onRequestAdd={openAddModal}
        onRequestDelete={setPendingDeleteNode}
        auditScore={auditSummary.score}
        auditAllPass={auditSummary.passed === auditSummary.checked}
        ipCareAlertLevel={ipCareAlertLevel}
        engineOn={engineOn}
        proxyWarning={proxyWarning}
        proxyLabel={proxyLabel}
        proxyTitle={proxyTitle}
        onDragMouseDown={handleDragMouseDown}
        onTitlebarDoubleClick={handleTitlebarDoubleClick}
        onToast={showToast}
      />

      <main className="relative flex min-w-0 flex-1 flex-col">
        <CockpitHeader
          title={pageTitle}
          onDragMouseDown={handleDragMouseDown}
          onDoubleClick={handleTitlebarDoubleClick}
          demoTag={!isTauriRuntime() && !HOST_ONLY.has(nav)}
          hostless={hostless}
          isHostView={HOST_ONLY.has(nav)}
          nodeLabel={cleanLabel(activeNode.name)}
          badge={
            <StatusBadge
              status={isDemo || !isTauriRuntime() ? "demo" : (snapshot?.healthStatus ?? "idle")}
              label={isDemo || !isTauriRuntime() ? "演示数据" : !snapshot ? "读取中" : undefined}
            />
          }
          toolbarSlot={setToolbarSlot}
          hasToolbarSlot={Boolean(proxyView)}
          onOpenPalette={openPalette}
          stage={updater.stage}
          releaseInfo={updater.releaseInfo}
          progressPct={updater.progressPct}
          totalBytes={updater.totalBytes}
          onOpenOverlay={updater.openOverlay}
          framelessWindow={platformInfo.framelessWindow}
        />

        <div ref={scrollRef} className="cockpit-scroll flex-1 overflow-y-auto px-6 pb-6 pt-2">
          <ErrorBoundary resetKey={`${nav}:${workspace}`}>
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
                  onNavigate={setNav}
                  onDraftChange={recordDraft}
                  toolbarSlot={toolbarSlot}
                  snapshots={snapshots}
                  nodeId={activeNode.id}
                  isProbing={isProbing}
                  onProbe={runFullProbe}
                  onToast={showToast}
                  pendingImport={deepLink.pending}
                  onPendingImportTaken={deepLink.clear}
                />
              )}
              {nav === "overview" &&
                hostless &&
                (nodesLoading ? (
                  <div role="status" className="page-loading">
                    正在读取主机…
                  </div>
                ) : (
                  <WelcomeCard onImport={() => setNav("profiles")} onAddHost={() => setAddModalOpen(true)} />
                ))}
              {nav === "overview" && !hostless && (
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
                  demo={isDemo}
                  node={activeNode}
                  clients={snapshot?.clients ?? []}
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
                  onToast={showToast}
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
          </ErrorBoundary>
        </div>
        <ToastLayer toast={toast} />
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

      {dialog?.kind === "palette" && (
        <Suspense fallback={null}>
          <CommandPalette open={dialog.open} actions={actions} onClose={closeDialog} />
        </Suspense>
      )}
      {dialog?.kind === "help" && (
        <Suspense fallback={null}>
          <ShortcutHelp open={dialog.open} onClose={closeDialog} />
        </Suspense>
      )}

      <AppConfirmDialogs
        leaveFor={leaveFor}
        pendingDeleteNode={pendingDeleteNode}
        onConfirmLeave={confirmLeave}
        onCloseLeave={closeLeave}
        onConfirmDelete={confirmDeleteNode}
        onCloseDelete={closeDeleteNode}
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
