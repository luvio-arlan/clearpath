import React, { useCallback, useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Activity,
  Gauge,
  Minimize2,
  Moon,
  Plus,
  Radar,
  Settings,
  ShieldCheck,
  Sun,
  Terminal,
  Trash2,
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
import { OverviewTab } from "./OverviewTab";
import { NetworkTab } from "./NetworkTab";
import { UsersTab } from "./UsersTab";
import { AuditTab } from "./AuditTab";
import { ShieldTab } from "./ShieldTab";
import { IpCareTab } from "./IpCareTab";
import { WifiDoctorTab } from "./WifiDoctorTab";
import { SettingsTab } from "./SettingsTab";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { summarizeAudit } from "../lib/diagnostic";
import pkg from "../../package.json";

type NavKey = "overview" | "network" | "wifi" | "users" | "audit" | "shield" | "ipcare" | "settings";

interface NavItem {
  id: NavKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const NAV_GROUPS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: "监控与订阅",
    items: [
      { id: "overview", label: "节点总览", icon: Gauge },
      { id: "network", label: "链路测速", icon: Activity },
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

const ALL_NAV_IDS: NavKey[] = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.id));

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
    theme,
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
    if (toast) setCachedToast(toast);
  }, [toast]);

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
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  return (
    <div className="cockpit-shell flex h-screen w-screen overflow-hidden">
      {/* Left Fleet & Navigation Rail */}
      <aside className="cockpit-rail flex w-[238px] shrink-0 flex-col">
        {platformInfo.framelessWindow ? (
          <div
            data-tauri-drag-region
            onMouseDown={handleDragMouseDown}
            onDoubleClick={handleTitlebarDoubleClick}
            className="titlebar-drag flex h-14 items-center justify-between px-4"
          >
            <div className="pointer-events-none flex min-w-0 items-center gap-2.5">
              <img
                src="/brand-icon.png"
                alt="Clearpath"
                className="h-8 w-8 shrink-0 rounded-[9px] shadow-md"
              />
              <div className="truncate text-[14px] font-semibold tracking-tight text-zinc-100">
                Clearpath
              </div>
            </div>
            <span className="pointer-events-none shrink-0 whitespace-nowrap rounded-md border border-white/8 bg-white/[0.04] px-2 py-0.5 font-mono-num text-[10px] tracking-wider text-zinc-400">
              v{updater.releaseInfo?.currentVersion ?? pkg.version}
            </span>
          </div>
        ) : (
          <>
            <div
              data-tauri-drag-region
              onMouseDown={handleDragMouseDown}
              onDoubleClick={handleTitlebarDoubleClick}
              className="titlebar-drag flex h-12 items-center justify-end px-4 pt-2"
            >
              <span className="pointer-events-none rounded-md border border-white/8 bg-white/[0.04] px-2 py-0.5 font-mono-num text-[10px] tracking-wider text-zinc-400">
                v{updater.releaseInfo?.currentVersion ?? pkg.version}
              </span>
            </div>

            <div
              data-tauri-drag-region
              onMouseDown={handleDragMouseDown}
              onDoubleClick={handleTitlebarDoubleClick}
              className="titlebar-drag px-4 pb-3 pt-1"
            >
              <div className="pointer-events-none flex items-center gap-2.5">
                <img
                  src="/brand-icon.png"
                  alt="Clearpath"
                  className="h-8 w-8 rounded-[9px] shadow-md"
                />
                <div className="text-[14px] font-semibold tracking-tight text-zinc-100">
                  Clearpath
                </div>
              </div>
            </div>
          </>
        )}

        {/* Fleet Nodes Section */}
        <div className="px-3 py-2">
          <div className="mb-1.5 flex items-center justify-between px-1.5">
            <span className="text-[10.5px] font-medium uppercase tracking-wider text-zinc-500">
              VPS 节点
            </span>
            <button
              onClick={() => setAddModalOpen(true)}
              title="接入新节点"
              aria-label="接入新节点"
              className="rounded-md p-1 text-zinc-400 transition hover:bg-white/10 hover:text-emerald-300"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="max-h-56 space-y-1 overflow-y-auto pr-0.5">
            {nodes.length === 0 ? (
              <div className="rounded-xl border border-sky-500/25 bg-sky-500/[0.08] px-3 py-2.5">
                <div className="flex items-center gap-1.5 text-[12px] font-medium text-sky-200">
                  <span>{activeNode.flag}</span>
                  <span className="truncate">{activeNode.city}</span>
                </div>
                <div className="mt-0.5 text-[10.5px] text-sky-300/75">
                  演示节点
                </div>
              </div>
            ) : (
              nodes.map((n) => {
                const selected = !isDemo && n.id === activeNode.id;
                return (
                  <div
                    key={n.id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={selected}
                    onClick={() => selectNode(n.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        selectNode(n.id);
                      }
                    }}
                    className={`group flex cursor-pointer items-center justify-between rounded-xl px-2.5 py-2 transition ${
                      selected
                        ? "border border-emerald-500/30 bg-emerald-500/[0.11] text-zinc-100"
                        : "border border-transparent text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[12px] font-medium">
                        <span>{n.flag}</span>
                        <span className="truncate">{n.city}</span>
                      </div>
                      <div className="mt-0.5 truncate font-mono-num text-[10.5px] text-zinc-500">
                        {n.host}
                      </div>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setPendingDeleteNode({ id: n.id, name: n.name });
                      }}
                      title="移除节点"
                      aria-label={`移除节点 ${n.name}`}
                      className="rounded-md p-1 text-zinc-600 opacity-0 transition hover:bg-rose-500/15 hover:text-rose-300 group-hover:opacity-100"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Grouped Navigation Links */}
        <nav className="mt-1.5 flex-1 space-y-3 overflow-y-auto px-3 pb-2">
          {NAV_GROUPS.map((group) => (
            <div key={group.title} className="space-y-0.5">
              <div className="mb-1 px-1.5 text-[10.5px] font-medium tracking-wider text-zinc-500">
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
                  item.id === "settings" && updater.stage === "available";
                const showIpCareAlertDot = item.id === "ipcare" && ipCareAlertLevel !== null;
                return (
                  <button
                    key={item.id}
                    onClick={() => setNav(item.id)}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-[12.5px] font-medium transition ${
                      active
                        ? "bg-white/10 text-zinc-50 shadow-sm"
                        : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Icon
                        className={`h-4 w-4 shrink-0 ${active ? "text-emerald-400" : "text-zinc-500"}`}
                      />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {showAuditScore && (
                      <span
                        className={`shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 font-mono-num text-[10px] font-semibold ${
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
                            ? "检测到 IP 高危或送中警报"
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
            </div>
          ))}
        </nav>

        {/* Bottom Collapse Button */}
        <div className="border-t border-white/[0.07] p-3">
          <button
            onClick={() => api.collapseToTray()}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-white/8 bg-white/[0.04] py-2 text-[12px] font-medium text-zinc-300 transition hover:border-white/15 hover:bg-white/[0.08] hover:text-zinc-100"
          >
            <Minimize2 className="h-3.5 w-3.5 text-emerald-400" />
            {platformInfo.supportsTrayTitle ? "收起至状态栏" : "收起至托盘"}
          </button>
        </div>
      </aside>

      {/* Main Telemetry Workspace */}
      <main className="relative flex min-w-0 flex-1 flex-col">
        {/* Top Draggable Header Bar */}
        <header
          data-tauri-drag-region
          onMouseDown={handleDragMouseDown}
          onDoubleClick={handleTitlebarDoubleClick}
          className="cockpit-header titlebar-drag flex h-14 shrink-0 items-center justify-between px-6"
        >
          <div className="pointer-events-none flex items-center gap-3">
            <h1 className="text-[15px] font-semibold tracking-tight text-zinc-100">
              {activeNode.name}
            </h1>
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
          </div>

          <div data-no-drag className="titlebar-nodrag flex items-center gap-2">
            <UpdateBanner
              stage={updater.stage}
              releaseInfo={updater.releaseInfo}
              hasNativeUpdater={updater.hasNativeUpdater}
              progressPct={updater.progressPct}
              onInstall={updater.installUpdate}
            />
            <button
              onClick={() => saveSettings({ theme: theme === "titanium" ? "obsidian" : "titanium" })}
              title={theme === "titanium" ? "切换到曜石暗黑皮肤" : "切换到原色钛合金浅色皮肤"}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-white/8 bg-white/[0.04] px-2.5 text-[11.5px] font-medium text-zinc-300 transition hover:bg-white/10 hover:text-zinc-100"
            >
              {theme === "titanium" ? (
                <>
                  <Sun className="h-3.5 w-3.5 text-amber-500" />
                  <span>钛合金</span>
                </>
              ) : (
                <>
                  <Moon className="h-3.5 w-3.5 text-sky-400" />
                  <span>曜石黑</span>
                </>
              )}
            </button>
            <button
              onClick={() => setAddModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-1.5 text-[12px] font-medium text-zinc-950 transition hover:bg-emerald-400"
            >
              <Plus className="h-3.5 w-3.5" />
              接入节点
            </button>
            {platformInfo.framelessWindow && (
              <>
                <span aria-hidden className="mx-1 h-4 w-px bg-white/10" />
                <WindowControls />
              </>
            )}
          </div>
        </header>

        {/* Active View Stage */}
        <div className="flex-1 overflow-y-auto px-5 py-3.5">
          {nav === "overview" && (
            <OverviewTab
              node={activeNode}
              snapshot={snapshot}
              carrierQuality={carrierQuality}
              ipCareReport={latestIpCare}
              isProbingCarriers={isProbingCarriers}
              onProbeCarriers={runCarrierProbe}
              onOpenIpCare={() => setNav("ipcare")}
              onShowQr={(title, url) => setQrState({ title, url })}
              onToast={showToast}
            />
          )}
          {nav === "network" && (
            <NetworkTab
              node={activeNode}
              platformInfo={platformInfo}
              snapshot={snapshot}
              history24h={history24h}
              aiProbes={aiProbes}
              leakResult={leakResult}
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
          {nav === "shield" && <ShieldTab shield={snapshot?.localShield ?? null} />}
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
              hasNativeUpdater={updater.hasNativeUpdater}
              progressPct={updater.progressPct}
              updateError={updater.errorMsg}
              onCheckUpdate={() => updater.checkForUpdates(false)}
              onInstallUpdate={updater.installUpdate}
            />
          )}
        </div>
        {/* Centered Workspace Toast Notification */}
        {toastPresence.mounted && (
          <div className="pointer-events-none absolute inset-x-0 top-[68px] z-40 flex justify-center px-6">
            <div
              data-state={toastPresence.phase === "entered" ? "open" : "closed"}
              className="toast-motion inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-[#0d121a]/95 px-4 py-2 text-[12px] font-medium text-emerald-200 shadow-2xl backdrop-blur-md"
            >
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
              <span>{toast ?? cachedToast}</span>
            </div>
          </div>
        )}
      </main>

      {/* Modals */}
      <AddNodeModal
        open={addModalOpen}
        inboxDir={settings?.inboxDir ?? "~/.local/share/clearpath/inbox"}
        platform={platformInfo.os}
        onClose={() => setAddModalOpen(false)}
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
    </div>
  );
};
