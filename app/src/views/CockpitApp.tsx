import React, { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Activity,
  Gauge,
  Minimize2,
  Plus,
  Radar,
  Route,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Users,
  Wifi,
} from "lucide-react";
import { useTelemetry } from "../hooks/useTelemetry";
import { useUpdater } from "../hooks/useUpdater";
import { StatusBadge } from "../components/StatusBadge";
import { AddNodeModal } from "../components/AddNodeModal";
import { QrModal } from "../components/QrModal";
import { ConfirmModal, useAnimatedPresence } from "../components/AnimatedModal";
import { UpdateBanner } from "../components/UpdateBanner";
import { WindowControls } from "../components/WindowControls";
import { NodeRailList } from "../components/NodeRailList";
import { WelcomeCard } from "../components/WelcomeCard";
import { lineHeadline } from "../lib/lines";
import { OverviewTab } from "./OverviewTab";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { summarizeAudit } from "../lib/diagnostic";
import pkg from "../../package.json";

const AppUpdateView = lazy(() => import("../components/AppUpdateView").then((m) => ({ default: m.AppUpdateView })));
const LiquidTooltipLayer = lazy(() => import("../components/LiquidTooltipLayer").then((m) => ({ default: m.LiquidTooltipLayer })));

// Secondary tabs are split into their own chunks and prefetched once the cockpit is idle,
// so first paint only parses the overview while tab switches stay instant.
const loadNetworkTab = () => import("./NetworkTab");
const loadUsersTab = () => import("./UsersTab");
const loadAuditTab = () => import("./AuditTab");
const loadShieldTab = () => import("./ShieldTab");
const loadIpCareTab = () => import("./IpCareTab");
const loadWifiDoctorTab = () => import("./WifiDoctorTab");
const loadProfilesTab = () => import("./ProfilesTab");
const loadSettingsTab = () => import("./SettingsTab");
const loadLineOverviewTab = () => import("./LineOverviewTab");
const NetworkTab = lazy(() => loadNetworkTab().then((m) => ({ default: m.NetworkTab })));
const UsersTab = lazy(() => loadUsersTab().then((m) => ({ default: m.UsersTab })));
const AuditTab = lazy(() => loadAuditTab().then((m) => ({ default: m.AuditTab })));
const ShieldTab = lazy(() => loadShieldTab().then((m) => ({ default: m.ShieldTab })));
const IpCareTab = lazy(() => loadIpCareTab().then((m) => ({ default: m.IpCareTab })));
const WifiDoctorTab = lazy(() => loadWifiDoctorTab().then((m) => ({ default: m.WifiDoctorTab })));
const ProfilesTab = lazy(() => loadProfilesTab().then((m) => ({ default: m.ProfilesTab })));
const SettingsTab = lazy(() => loadSettingsTab().then((m) => ({ default: m.SettingsTab })));
const LineOverviewTab = lazy(() => loadLineOverviewTab().then((m) => ({ default: m.LineOverviewTab })));
const prefetchTabs = () => [loadNetworkTab, loadUsersTab, loadAuditTab, loadShieldTab, loadIpCareTab, loadWifiDoctorTab, loadProfilesTab, loadSettingsTab].forEach((load) => void load().catch(() => {}));

type NavKey = "overview" | "proxy" | "network" | "profiles" | "wifi" | "users" | "audit" | "shield" | "ipcare" | "settings";

interface NavItem {
  id: NavKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const NAV_GROUPS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: "监控",
    items: [
      { id: "overview", label: "节点总览", icon: Gauge },
      { id: "proxy", label: "代理线路", icon: Route },
      { id: "network", label: "链路测速", icon: Activity },
      { id: "profiles", label: "订阅配置", icon: SlidersHorizontal },
      { id: "users", label: "用户订阅", icon: Users },
    ],
  },
  {
    title: "诊断与防护",
    items: [
      { id: "wifi", label: "Wi-Fi 诊断", icon: Wifi },
      { id: "shield", label: "防泄露盾", icon: ShieldCheck },
      { id: "ipcare", label: "IP 养护", icon: Radar },
      { id: "audit", label: "内核体检", icon: Terminal },
    ],
  },
  {
    title: "系统",
    items: [{ id: "settings", label: "系统设置", icon: Settings }],
  },
];

const NAV_GROUPS_NO_USERS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: NAV_GROUPS[0].title,
    items: NAV_GROUPS[0].items.filter((item) => item.id !== "users"),
  },
  NAV_GROUPS[1],
  NAV_GROUPS[2],
];

const ALL_NAV_IDS: NavKey[] = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.id));
/** Tabs that need a host of the user's own; hidden when a subscription alone drives the line. */
const HOST_ONLY: ReadonlySet<NavKey> = new Set(["proxy", "network", "users", "audit", "ipcare"]);
const NAV_GROUPS_LINE = NAV_GROUPS.map((g) => ({
  title: g.title,
  items: g.items
    .filter((i) => !HOST_ONLY.has(i.id))
    .map((i) => (i.id === "overview" ? { ...i, label: "线路总览" } : i)),
}));

export const CockpitApp: React.FC = () => {
  const initialTab = (() => {
    const t = new URLSearchParams(window.location.search).get("tab") as NavKey | null;
    return t && ALL_NAV_IDS.includes(t) ? t : "overview";
  })();
  const [nav, setNav] = useState<NavKey>(initialTab);
  const [addModalOpen, setAddModalOpen] = useState(false);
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
  const head = hostless && live ? lineHeadline(live) : null;
  const isDirectMode = Boolean(
    snapshot?.localShield.mihomoConnected && snapshot.localShield.mode === "direct"
  );
  const showUsersTab = (snapshot?.clients.length ?? 0) > 1;
  const visibleNavGroups = hostless ? NAV_GROUPS_LINE : showUsersTab ? NAV_GROUPS : NAV_GROUPS_NO_USERS;
  useEffect(() => {
    if ((nav === "users" && snapshot && !showUsersTab) || (hostless && HOST_ONLY.has(nav))) setNav("overview");
  }, [nav, snapshot, showUsersTab, hostless]);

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
  }, []);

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

        <NodeRailList
          nodes={nodes}
          activeNode={activeNode}
          isDemo={isDemo}
          hostless={hostless && live ? { title: live.profileName, subtitle: `订阅模式 · ${live.nodeCount} 条线路` } : undefined}
          onSelectNode={selectNode}
          onReorderNodes={reorderNodes}
          onRequestAdd={() => setAddModalOpen(true)}
          onRequestDelete={setPendingDeleteNode}
        />

        <nav className="rail-scroll mt-[var(--rail-gap)] min-h-0 flex-1 space-y-[var(--rail-gap)] overflow-y-auto px-3 pb-4">
          {visibleNavGroups.map((group) => (
            <div key={group.title} className="space-y-0.5">
              <div className="mb-1.5 px-3 text-[11px] font-semibold text-zinc-500">
                {group.title}
              </div>
              {group.items.map((item) => {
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
                    {showUpdateDot && (
                      <span
                        title={`发现新版本 v${updater.releaseInfo?.latestVersion ?? ""}`}
                        className="h-2 w-2 shrink-0 rounded-full bg-emerald-400"
                      />
                    )}
                  </button>
                );
              })}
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
          <div className="pointer-events-none flex min-w-0 items-center gap-2.5">
            <h1 className="truncate text-[17px] font-semibold tracking-[-0.015em] text-zinc-100">
              {head ? `${head.flag} ${head.title}` : activeNode.name}
            </h1>
            <StatusBadge
              status={
                isDirectMode
                  ? "degraded"
                  : hostless && live && !live.mihomoConnected
                    ? "idle"
                    : snapshot?.healthStatus ?? "demo"
              }
              label={
                isDirectMode
                  ? "直连模式"
                  : hostless && live && !live.mihomoConnected
                    ? "未接管"
                    : isDemo && !hostless
                      ? "演示数据"
                      : snapshot?.healthStatus === "optimal"
                        ? "链路极佳"
                        : snapshot?.healthStatus === "degraded"
                          ? "轻微波动"
                          : "需要关注"
              }
            />
          </div>

          <div data-no-drag className="titlebar-nodrag flex items-center gap-2">
            <UpdateBanner
              stage={updater.stage}
              releaseInfo={updater.releaseInfo}
              progressPct={updater.progressPct}
              totalBytes={updater.totalBytes}
              onInstall={updater.installUpdate}
              onOpenOverlay={updater.openOverlay}
            />
            <button
              onClick={() => setAddModalOpen(true)}
              title="自动识别出口、AI 托管或手动录入观测节点"
              className="lg-cta inline-flex h-8 items-center gap-1.5 rounded-full pl-3 pr-3.5 text-[13px] font-medium"
            >
              <Plus className="h-4 w-4" strokeWidth={2.25} />
              接入节点
            </button>
            {platformInfo.framelessWindow && (
              <>
                <span aria-hidden className="mx-1 h-4 w-px bg-hairline" />
                <WindowControls />
              </>
            )}
          </div>
        </header>

        <div className="cockpit-scroll flex-1 overflow-y-auto px-6 pb-6 pt-2">
          <Suspense fallback={null}>
            {nav === "overview" && hostless && snapshot && (
              <LineOverviewTab
                snapshot={snapshot}
                live={live}
                os={platformInfo.os}
                isProbing={isProbing}
                onProbe={runFullProbe}
                onOpenProfiles={() => setNav("profiles")}
                onToast={showToast}
              />
            )}
            {nav === "proxy" && snapshot && (
              <LineOverviewTab
                snapshot={snapshot}
                live={live}
                os={platformInfo.os}
                isProbing={isProbing}
                onProbe={runFullProbe}
                onOpenProfiles={() => setNav("profiles")}
                onToast={showToast}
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
            {nav === "profiles" && (
              <ProfilesTab
                mihomoConnected={Boolean(snapshot?.localShield.mihomoConnected)}
                onToast={showToast}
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
