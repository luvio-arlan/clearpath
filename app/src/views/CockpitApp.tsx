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

export const CockpitApp: React.FC = () => {
  const [{ page, workspace }, setLocation] = useState(startLocation);
  const vpsWorkspace = workspace === "vps";
  const proxyView = proxyPage(page);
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
    setLocation((prev) => ({ page: key, workspace: workspaceFor(key, prev.workspace) }));
  }, []);
  const switchMode = (mode: WorkspaceMode) => {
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
  };
  const [addModalOpen, setAddModalOpenRaw] = useState(false);
  const [addModalLoaded, setAddModalLoaded] = useState(false);
  const setAddModalOpen = useCallback((open: boolean) => {
    if (open) setAddModalLoaded(true);
    setAddModalOpenRaw(open);
  }, []);
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null);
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
    nodesLoading,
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
  const hostless = nodes.length === 0;
  const nav = hostless && HOST_ONLY.has(page) ? "overview" : page;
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
  const vpsItems = hostless ? VPS_NAV.filter((item) => item.id === "overview") : VPS_NAV;
  const engine = useEngineStatus();
  const engineOn = engine.phase === "running";
  const isDirectMode = engineOn && normalizeMode(engine.mode) === "direct";
  const proxyWarning = isDirectMode || (!engine.tunEnabled && !engine.systemProxy) || !!engine.lastError;
  const pageTitle = ALL_ITEMS.find((i) => i.id === nav)?.label ?? "导出配置";
  // biome-ignore lint/correctness/useExhaustiveDependencies: 切换页面或工作区时滚回顶部
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [nav, workspace, scrollRef]);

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
    const showIpCareMark = item.id === "ipcare" && ipCareAlertLevel !== null;
    const showProxyMark = item.id === "proxy" && engineOn;
    const proxyTitle = engine.lastError
      ? "代理异常 · 请检查系统代理"
      : isDirectMode
        ? "直连中 · 不经代理"
        : !engine.tunEnabled && !engine.systemProxy
          ? "仅代理端口 · 系统未接管"
          : "代理运行中";
    const proxyLabel = engine.lastError ? "代理异常" : isDirectMode ? "直连" : !engine.tunEnabled && !engine.systemProxy ? "仅端口" : "运行中";
    const ipTitle = ipCareAlertLevel === "high" ? "检测到 IP 高危或地区异常" : "检测到 IP 纯净度或区域波动";
    const ipLabel = ipCareAlertLevel === "high" ? "高危" : "波动";
    return (
      <button
        type="button"
        key={item.id}
        onClick={() => setNav(item.id)}
        aria-current={active ? "page" : undefined}
        title={showProxyMark ? proxyTitle : showIpCareMark ? ipTitle : undefined}
        className={`flex h-[var(--rail-row)] w-full items-center justify-between gap-2 rounded-[10px] px-3 text-[13px] outline-none transition-colors ${
          active ? "lg-nav-active font-medium text-[var(--ink-primary)]" : "text-zinc-200 hover:bg-hover"
        }`}
      >
        <span className="flex min-w-0 items-center gap-3">
          <Icon className={`h-[17px] w-[17px] shrink-0 ${active ? "text-[var(--ink-primary)]" : "text-zinc-400"}`} />
          <span className="truncate">{item.label}</span>
        </span>
        <span className="flex w-[46px] shrink-0 items-center justify-end gap-1">
          {showAuditScore && (
            <span
              className={`whitespace-nowrap rounded-full px-1.5 font-mono-num text-[11px] font-semibold leading-[18px] ${
                auditAllPass ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-300"
              }`}
            >
              {auditSummary.score}
            </span>
          )}
          {showIpCareMark && (
            <span
              className={`inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-medium ${ipCareAlertLevel === "high" ? "text-rose-300" : "text-amber-300"}`}
            >
              <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${ipCareAlertLevel === "high" ? "bg-rose-400" : "bg-amber-400"}`} />
              {ipLabel}
            </span>
          )}
          {showProxyMark && (
            <span
              className={`inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-medium ${proxyWarning ? "text-amber-300" : "text-emerald-300"}`}
            >
              <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${proxyWarning ? "bg-amber-400" : "bg-emerald-400"}`} />
              {proxyLabel}
            </span>
          )}
        </span>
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
          <SegmentedControl label="工作区" value={workspace} options={MODES} onChange={switchMode} />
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
                        onSelectNode={selectNode}
                        onReorderNodes={reorderNodes}
                        onRenameNode={renameNode}
                        onRequestAdd={() => setAddModalOpen(true)}
                        onRequestDelete={setPendingDeleteNode}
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
          className="cockpit-header titlebar-drag grid h-[60px] shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 pl-6 pr-4"
        >
          <div className="pointer-events-none flex min-w-0 items-center gap-2.5">
            <h1 className="shrink-0 whitespace-nowrap text-[20px] font-semibold leading-[26px] tracking-[-0.02em] text-[var(--ink-primary)]">{pageTitle}</h1>
            {!isTauriRuntime() && !HOST_ONLY.has(nav) && (
              <span className="inline-flex h-[22px] shrink-0 items-center rounded-full bg-fill px-2 text-[12px] text-zinc-400">演示数据</span>
            )}
            {HOST_ONLY.has(nav) && !hostless && (
              <>
                <span className="min-w-0 truncate text-[13px] text-zinc-500" data-tip-overflow="" title={cleanLabel(activeNode.name)}>
                  {cleanLabel(activeNode.name)}
                </span>
                <StatusBadge
                  status={isDemo || !isTauriRuntime() ? "demo" : (snapshot?.healthStatus ?? "idle")}
                  label={isDemo || !isTauriRuntime() ? "演示数据" : !snapshot ? "读取中" : undefined}
                />
              </>
            )}
          </div>
          {proxyView ? <div ref={setToolbarSlot} className="flex min-w-0 items-center gap-2 pl-2" /> : <span aria-hidden />}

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
          <div className="pointer-events-none absolute inset-x-0 bottom-5 z-40 flex justify-center px-4">
            <div
              role="status"
              aria-live="polite"
              data-state={toastPresence.phase === "entered" ? "open" : "closed"}
              className="toast-motion liquid-toast inline-flex max-w-[min(440px,100%)] items-start gap-2 rounded-[12px] px-4 py-2.5 text-[12px] font-medium leading-[18px] text-zinc-200"
            >
              <span className="min-w-0 break-words">{toast ?? cachedToast}</span>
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
