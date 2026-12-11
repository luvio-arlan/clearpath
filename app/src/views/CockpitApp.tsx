import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Activity,
  Gauge,
  Minimize2,
  Radar,
  Route,
  Settings,
  ShieldCheck,
  Terminal,
  Users,
  Wifi,
} from "lucide-react";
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
import { NodeRailList } from "../components/NodeRailList";
import { WelcomeCard } from "../components/WelcomeCard";
import { cleanLabel } from "../lib/display";
import type { ProxyView } from "./ProxyTab";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { useDeepLinkImport } from "../hooks/useDeepLinkImport";
import { summarizeAudit } from "../lib/diagnostic";
import pkg from "../../package.json";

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
const prefetchTabs = () => [loadOverviewTab, loadNetworkTab, loadUsersTab, loadAuditTab, loadShieldTab, loadIpCareTab, loadWifiDoctorTab, loadProxyTab, loadSettingsTab].forEach((load) => void load().catch(() => {}));

type NavKey = "overview" | "proxy" | "network" | "profiles" | "wifi" | "users" | "audit" | "shield" | "ipcare" | "settings";

interface NavItem {
  id: NavKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const PROXY_NAV: NavItem = { id: "proxy", label: "代理", icon: Route };
// 节点列表只作用于下面这组 VPS 页面，与本机代理分栏，避免看起来像全局开关
const VPS_NAV: NavItem[] = [
  { id: "overview", label: "节点总览", icon: Gauge },
  { id: "network", label: "链路测速", icon: Activity },
  { id: "users", label: "用户订阅", icon: Users },
  { id: "ipcare", label: "IP 养护", icon: Radar },
  { id: "audit", label: "内核体检", icon: Terminal },
];
const NAV_GROUPS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: "本机诊断",
    items: [
      { id: "wifi", label: "Wi-Fi 诊断", icon: Wifi },
      { id: "shield", label: "防泄露盾", icon: ShieldCheck },
    ],
  },
  { title: "系统", items: [{ id: "settings", label: "系统设置", icon: Settings }] },
];
const ALL_ITEMS: NavItem[] = [PROXY_NAV, ...VPS_NAV, ...NAV_GROUPS.flatMap((g) => g.items)];
const ALL_NAV_IDS: NavKey[] = [...ALL_ITEMS.map((i) => i.id), "profiles"];
const HOST_ONLY: ReadonlySet<NavKey> = new Set(VPS_NAV.map((i) => i.id));

export const CockpitApp: React.FC = () => {
  const initialTab = (() => {
    const t = new URLSearchParams(window.location.search).get("tab") as NavKey | null;
    return t && ALL_NAV_IDS.includes(t) ? t : "proxy";
  })();
  const [nav, setNavRaw] = useState<NavKey>(initialTab === "profiles" ? "proxy" : initialTab);
  const [proxyView, setProxyView] = useState<ProxyView>(initialTab === "profiles" ? "subs" : "overview");
  const setNav = useCallback((key: NavKey) => {
    if (key === "profiles") {
      setProxyView("subs");
      setNavRaw("proxy");
    } else {
      setNavRaw(key);
    }
  }, []);
  const [addModalOpen, setAddModalOpenRaw] = useState(false);
  const [addModalLoaded, setAddModalLoaded] = useState(false);
  const setAddModalOpen = useCallback((open: boolean) => {
    if (open) setAddModalLoaded(true);
    setAddModalOpenRaw(open);
  }, []);
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null);
  const [qrState, setQrState] = useState<{ title: string; url: string } | null>(null);
  const [pendingDeleteNode, setPendingDeleteNode] = useState<{ id: string; name: string } | null>(
    null
  );
  const [cachedToast, setCachedToast] = useState<string>("");

  const handleDragMouseDown = useCallback((e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0 || e.detail >= 2 || !isTauriRuntime()) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, textarea, select, a, [data-no-drag]")) return;
    e.preventDefault();
    getCurrentWindow().startDragging().catch(() => {});
  }, []);

  const handleTitlebarDoubleClick = useCallback((e: React.MouseEvent<HTMLElement>) => {
    if (!isTauriRuntime()) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, textarea, select, a, [data-no-drag]")) return;
    getCurrentWindow().toggleMaximize().catch(() => {});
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
    ? latestIpCare.riskLevel === "high" ||
      latestIpCare.googleRadar.status === "cn_locked" ||
      latestIpCare.dnsblListed > 0
      ? "high"
      : latestIpCare.riskLevel === "watch" || latestIpCare.googleRadar.status === "drifted"
        ? "watch"
        : null
    : null;

  const updater = useUpdater(settings?.autoCheckUpdates ?? true);
  const toastPresence = useAnimatedPresence(Boolean(toast), 180);

  useEffect(() => {
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(prefetchTabs, { timeout: 1500 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(prefetchTabs, 1500);
    return () => window.clearTimeout(id);
  }, []);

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
    if (!exitIp || followedIp.current === exitIp) return;
    followedIp.current = exitIp;
    const hit = nodes.find((n) => n.host === exitIp);
    if (hit && hit.id !== activeNode.id) selectNode(hit.id);
  }, [exitIp, nodes, activeNode.id, selectNode]);
  const showUsersTab = (snapshot?.clients.length ?? 0) > 1;
  const vpsItems = hostless ? [] : VPS_NAV.filter((i) => i.id !== "users" || showUsersTab);
  const engine = useEngineStatus();
  const engineOn = engine.phase === "running";
  const isDirectMode = engineOn && normalizeMode(engine.mode) === "direct";
  const pageTitle = ALL_ITEMS.find((i) => i.id === nav)?.label ?? "Clearpath";
  useEffect(() => {
    if ((nav === "users" && snapshot && !showUsersTab) || (hostless && HOST_ONLY.has(nav))) setNav("proxy");
  }, [nav, snapshot, showUsersTab, hostless, setNav]);

  const deepLink = useDeepLinkImport();
  useEffect(() => {
    if (deepLink.pending) setNav("profiles");
  }, [deepLink.pending, setNav]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    subscribeEvent<string>("cockpit://navigate-tab", (tab) => {
      if (!active) return;
      const candidate = tab as NavKey;
      if (ALL_NAV_IDS.includes(candidate)) {
        setNav(candidate);
      }
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    }).catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, [setNav]);

  const renderNavItem = (item: NavItem) => {
    const Icon = item.icon;
    const active = nav === item.id;
    const showAuditScore =
      item.id === "audit" && auditSummary.score !== null;
    const auditAllPass =
      auditSummary.passed === auditSummary.checked;
    const showUpdateDot =
      item.id === "settings" &&
      (updater.stage === "available" ||
        updater.stage === "downloading" ||
        updater.stage === "installing");
    const showIpCareAlertDot = item.id === "ipcare" && ipCareAlertLevel !== null;
    return (
      <button
        key={item.id}
        onClick={() => setNav(item.id)}
        aria-current={active ? "page" : undefined}
        className={`flex h-[var(--rail-row)] w-full items-center justify-between rounded-[10px] px-3 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-sky-500/50 ${
          active
            ? "lg-nav-active font-medium text-zinc-100"
            : "text-zinc-200 hover:bg-hover"
        }`}
      >
        <span className="flex min-w-0 items-center gap-3">
          <Icon
            className={`h-[17px] w-[17px] shrink-0 ${active ? "text-emerald-400" : "text-zinc-400"}`}
          />
          <span className="truncate">{item.label}</span>
        </span>
        {showAuditScore && (
          <span
            className={`shrink-0 whitespace-nowrap rounded-full px-1.5 font-mono-num text-[11px] font-semibold leading-[18px] ${
              auditAllPass
                ? "bg-emerald-500/15 text-emerald-300"
                : "bg-amber-500/15 text-amber-300"
            }`}
          >
            {auditSummary.score}
          </span>
        )}
        {showIpCareAlertDot && (
          <span
            title={
              ipCareAlertLevel === "high"
                ? "检测到 IP 高危或地区异常"
                : "检测到 IP 纯净度或区域波动"
            }
            className={`h-2 w-2 shrink-0 rounded-full ${
              ipCareAlertLevel === "high" ? "bg-rose-400" : "bg-amber-400"
            }`}
          />
        )}
        {item.id === "proxy" && engineOn && (
          <span
            title={isDirectMode ? "直连中 · 不经代理" : "代理运行中"}
            className={`h-2 w-2 shrink-0 rounded-full ${isDirectMode ? "bg-amber-400" : "bg-emerald-400"}`}
          />
        )}
        {showUpdateDot && (
          <span
            title={`发现新版本 v${updater.releaseInfo?.latestVersion ?? ""}`}
            className="h-2 w-2 shrink-0 rounded-full bg-emerald-400"
          />
        )}
      </button>
    );
  };

  return (
    <div className="cockpit-shell flex h-screen w-screen overflow-hidden">
      <aside className="cockpit-rail flex w-[var(--rail-w)] shrink-0 flex-col overflow-hidden">
        <div
          data-tauri-drag-region
          onMouseDown={handleDragMouseDown}
          onDoubleClick={handleTitlebarDoubleClick}
          className={`titlebar-drag flex justify-between gap-2 px-[18px] ${
            platformInfo.framelessWindow ? "h-[64px] items-center" : "h-[92px] items-end pb-4"
          }`}
        >
          <div className="pointer-events-none flex min-w-0 items-center gap-2.5">
            <img src="/brand-icon.png" alt="Clearpath" className="h-7 w-7 shrink-0 rounded-[8px] shadow-sm" />
            <div className="truncate text-[15px] font-semibold tracking-[-0.01em] text-zinc-100">Clearpath</div>
          </div>
          <span className="pointer-events-none shrink-0 whitespace-nowrap font-mono-num text-[11px] text-zinc-500">
            v{updater.releaseInfo?.currentVersion ?? pkg.version}
          </span>
        </div>

        <nav className="rail-scroll min-h-0 flex-1 space-y-[var(--rail-gap)] overflow-y-auto px-3 pb-4 pt-1">
          <div className="space-y-0.5">
            <div className="mb-1.5 px-3 text-[11px] font-semibold text-zinc-500">本机代理</div>
            {renderNavItem(PROXY_NAV)}
          </div>

          <div className="space-y-0.5">
            <div className="-mx-3">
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
            </div>
            {vpsItems.map(renderNavItem)}
          </div>

          {NAV_GROUPS.map((group) => (
            <div key={group.title} className="space-y-0.5">
              <div className="mb-1.5 px-3 text-[11px] font-semibold text-zinc-500">{group.title}</div>
              {group.items.map(renderNavItem)}
              {group.title === "系统" && (
                <button
                  onClick={() => api.collapseToTray().catch(() => {})}
                  title={platformInfo.supportsTrayTitle ? "隐藏主窗口并常驻顶部状态栏" : "隐藏主窗口并常驻系统托盘"}
                  className="flex h-[var(--rail-row)] w-full items-center gap-3 rounded-[10px] px-3 text-[13px] text-zinc-300 transition-colors hover:bg-hover hover:text-zinc-100"
                >
                  <Minimize2 className="h-[17px] w-[17px] shrink-0 text-zinc-400" />
                  <span className="truncate">{platformInfo.supportsTrayTitle ? "收起至状态栏" : "收起至托盘"}</span>
                </button>
              )}
            </div>
          ))}
        </nav>

      </aside>

      <main className="relative flex min-w-0 flex-1 flex-col">
        <header
          data-tauri-drag-region
          onMouseDown={handleDragMouseDown}
          onDoubleClick={handleTitlebarDoubleClick}
          className="cockpit-header titlebar-drag flex h-[60px] shrink-0 items-center justify-between pl-6 pr-4"
        >
          <div className="pointer-events-none flex min-w-0 items-center gap-3">
            <h1 className="shrink-0 whitespace-nowrap text-[20px] font-semibold tracking-[-0.02em] text-zinc-100">{pageTitle}</h1>
            {HOST_ONLY.has(nav) && (
              <>
                <span className="min-w-0 truncate text-[13px] text-zinc-500">{cleanLabel(activeNode.name)}</span>
                <StatusBadge
                  status={snapshot?.healthStatus ?? "demo"}
                  label={
                    isDemo
                      ? "演示数据"
                      : snapshot?.healthStatus === "optimal"
                        ? "链路极佳"
                        : snapshot?.healthStatus === "degraded"
                          ? "轻微波动"
                          : "需要关注"
                  }
                />
              </>
            )}
          </div>
          {nav === "proxy" && <div ref={setToolbarSlot} className="flex min-w-0 flex-1 items-center gap-2 pl-4" />}

          <div data-no-drag className="titlebar-nodrag flex items-center gap-2">
            <UpdateBanner
              stage={updater.stage}
              releaseInfo={updater.releaseInfo}
              progressPct={updater.progressPct}
              totalBytes={updater.totalBytes}
              onInstall={updater.installUpdate}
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
          <Suspense fallback={null}>
            {nav === "proxy" && (
              <ProxyTab
                view={proxyView}
                onViewChange={setProxyView}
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
            {nav === "overview" && !hostless && nodes.length === 0 && (
              <WelcomeCard onImport={() => setNav("profiles")} onAddHost={() => setAddModalOpen(true)} />
            )}
            {nav === "overview" && !hostless && (
              <OverviewTab
                node={activeNode}
                snapshot={snapshot}
                ipCareReport={latestIpCare}
                onOpenIpCare={() => setNav("ipcare")}
                onShowQr={(title, url) => setQrState({ title, url })}
                onToast={showToast}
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
                node={activeNode}
                clients={snapshot?.clients ?? []}
                onShowQr={(title, url) => setQrState({ title, url })}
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
                nodeHost={activeNode.host}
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
                stageDetail={updater.stageDetail}
                updateError={updater.errorMsg}
                onCheckUpdate={() => updater.checkForUpdates(false)}
                onInstallUpdate={updater.installUpdate}
                onOpenUpdateOverlay={updater.openOverlay}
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
              className="toast-motion liquid-toast inline-flex items-center gap-2 rounded-full px-4 py-2 text-[12px] font-medium text-emerald-200"
            >
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
              <span>{toast ?? cachedToast}</span>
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

      <QrModal
        title={qrState?.title ?? ""}
        url={qrState?.url ?? null}
        onClose={() => setQrState(null)}
      />

      <ConfirmModal
        open={Boolean(pendingDeleteNode)}
        title="移除节点"
        message={
          pendingDeleteNode
            ? `确定移除节点「${pendingDeleteNode.name}」并清理本地凭据？`
            : ""
        }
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
