import type { TrafficFrame } from "../types/traffic";
import type { Sample } from "./inspection";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { CloseReport, CloseTarget, ConnectionsSnapshot, KernelLogBatch, KernelLogLevel } from "../types/activity";
import type {
  AiProbeResult,
  AppSettings,
  AppSettingsPatch,
  AuditReport,
  CachedDiagnostics,
  CarrierQualitySnapshot,
  DetectedExitNode,
  GitHubReleaseInfo,
  HandoffPayload,
  HistoryBucket,
  IpCareNodeState,
  IpIntelKeysPatch,
  IpIntelKeysStatus,
  LeakCheckResult,
  LiveTrafficEvent,
  LocalWifiReport,
  NodeConfig,
  PlatformInfo,
  StabilityRange,
  StabilityReport,
  ProxySnapshot,
  TelemetrySnapshot,
  WifiFixAction,
  WifiQuickFixResult,
} from "../types/telemetry";
import type {
  BatchImportNodesRequest,
  BatchImportNodesResult,
  ComposedConfigResult,
  CustomConfig,
  ExportClashConfigRequest,
  ImportSubscriptionRequest,
  MihomoApplyResult,
  SubscriptionProfile,
  UpdateSubscriptionQuotaRequest,
} from "../types/subscription";
import type {
  AiBridgeStatus,
  DeepLinkImport,
  EngineMode,
  EngineStatus,
  ExitIpDetail,
  ExitProfileSnapshot,
  LiveRule,
  ProxyCatalog,
  RestoreSummary,
  RouteTrace,
  WebDavStatus,
} from "../types/engine";

export const isTauriRuntime = (): boolean => import.meta.env?.MODE === "desktop" || (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window);

interface ReleaseCheck {
  info: GitHubReleaseInfo;
  checkedAtMs: number;
  cached: boolean;
}

export async function browserPreview() {
  if (import.meta.env.MODE === "desktop") throw new Error("预览数据仅供浏览器使用");
  return import("./preview");
}

function previewMain(tab: string): Promise<void> {
  const url = new URL(window.location.href);
  url.searchParams.delete("view");
  url.searchParams.delete("mode");
  url.searchParams.set("tab", tab);
  window.location.assign(url);
  return Promise.resolve();
}

// The main window can be recreated within the same UI process. Start a new
// read above the preceding webview's id, including rapid remounts in one ms.
let telemetryReader = 0;
let chartSequence = 0;

export const api = {
  paintTraffic: (frame: TrafficFrame | null): Promise<boolean> => {
    chartSequence = Math.max(chartSequence + 1, Date.now() * 1000);
    return invoke("paint_traffic", { sequence: chartSequence, frame });
  },
  listNodes: (): Promise<NodeConfig[]> => invoke("list_nodes"),
  getRecentLogs: (limit?: number): Promise<string[]> => invoke("get_recent_logs", { limit: limit ?? null }),
  recordUiError: (scope: string, message: string): Promise<void> => invoke("record_ui_error", { scope, message }),
  approveIdleRelease: (ticket: number, tab: string): Promise<void> => invoke("approve_idle_release", { ticket, tab }),
  reportFirstPaint: (view: "main" | "popover"): Promise<void> => invoke("report_first_paint", { view }),
  copyActiveSubscription: (nodeId: string): Promise<boolean> => invoke("copy_active_subscription", { nodeId }),
  getActiveNodeId: (): Promise<string | null> => invoke("get_active_node_id"),
  setActiveNode: (nodeId: string): Promise<void> => invoke("set_active_node", { nodeId }),
  detectCurrentExitNode: (): Promise<DetectedExitNode> => invoke("detect_current_exit_node"),
  upsertNode: (payload: HandoffPayload): Promise<NodeConfig> => invoke("upsert_node", { payload }),
  deleteNode: (nodeId: string): Promise<NodeConfig[]> => invoke("delete_node", { nodeId }),
  reorderNodes: (nodeIds: string[]): Promise<NodeConfig[]> => invoke("reorder_nodes", { nodeIds }),
  renameNode: (nodeId: string, name: string): Promise<NodeConfig[]> => invoke("rename_node", { nodeId, name }),
  getLatestTelemetry: (proxyOnly = false): Promise<ProxySnapshot | null> => {
    telemetryReader = Math.max(telemetryReader + 1, Date.now() * 1000);
    return invoke("get_latest_telemetry", { reader: telemetryReader, proxyOnly });
  },
  pauseTelemetry: (): Promise<void> => invoke("pause_telemetry", { reader: telemetryReader }),
  getLiveTrafficHistory: (): Promise<LiveTrafficEvent[]> => invoke("get_live_traffic_history"),
  getCachedDiagnostics: (): Promise<CachedDiagnostics> => invoke("get_cached_diagnostics"),
  getHistory24h: (nodeId?: string): Promise<HistoryBucket[]> => invoke("get_history_24h", { nodeId: nodeId ?? null }),
  getStabilityReport: (nodeId?: string, range: StabilityRange = "24h"): Promise<StabilityReport> =>
    invoke("get_stability_report", { nodeId: nodeId ?? null, range }),
  triggerRefresh: (forceClients = false): Promise<TelemetrySnapshot | null> => invoke("trigger_refresh", { forceClients }),
  probeAiEndpoints: (): Promise<AiProbeResult[]> => invoke("probe_ai_endpoints_cmd"),
  probeCarrierQuality: (): Promise<CarrierQualitySnapshot | null> => invoke("probe_carrier_quality_cmd"),
  runLeakCheck: (): Promise<LeakCheckResult> => invoke("run_leak_check_cmd"),
  probeExitProfile: (force = false): Promise<ExitProfileSnapshot> => invoke("probe_exit_profile_cmd", { force }),
  runSshAudit: (nodeId?: string): Promise<AuditReport> => invoke("run_ssh_audit_cmd", { nodeId: nodeId ?? null }),
  runIpCare: (nodeId?: string): Promise<IpCareNodeState> => invoke("run_ip_care_cmd", { nodeId: nodeId ?? null }),
  getIntelKeysStatus: (): Promise<IpIntelKeysStatus> => invoke("get_intel_keys_status"),
  saveIntelKeys: (patch: IpIntelKeysPatch): Promise<IpIntelKeysStatus> => invoke("save_intel_keys", { patch }),
  runLocalWifiDiag: (includeSpeedTest: boolean): Promise<LocalWifiReport> => invoke("run_local_wifi_diag_cmd", { includeSpeedTest }),
  runWifiSafeFix: (action: WifiFixAction): Promise<WifiQuickFixResult> => invoke("run_wifi_safe_fix_cmd", { action }),
  getSettings: (): Promise<AppSettings> => invoke("get_settings"),
  updateSettings: (patch: AppSettingsPatch): Promise<AppSettings> => invoke("update_settings", { patch }),
  getPlatformInfo: (): Promise<PlatformInfo> => invoke("get_platform_info"),
  playUiSound: (cue: string): Promise<boolean> => invoke("play_ui_sound", { cue }),
  getCachedRelease: (): Promise<ReleaseCheck | null> => invoke("get_cached_release"),
  checkGitHubRelease: (automatic: boolean): Promise<ReleaseCheck> => invoke("check_github_release_cmd", { automatic }),
  prepareForUpdate: (): Promise<void> => invoke("prepare_for_update"),
  openMainTab: (tab: string): Promise<void> => (isTauriRuntime() ? invoke("open_main_tab", { tab }) : previewMain(tab)),
  collapseToTray: (): Promise<void> => invoke("collapse_to_tray"),
  popoverVisibility: (): Promise<{ seq: number; open: boolean; anchorX: number; placement: string; mode: string }> => invoke("popover_visibility"),
  hidePopover: (): Promise<void> => invoke("hide_popover"),
  restartApp: (): Promise<void> => (isTauriRuntime() ? invoke("restart_app") : previewMain("proxy")),
  quitApp: (): Promise<void> => (isTauriRuntime() ? invoke("quit_app") : previewMain("proxy")),
  listSubscriptions: (): Promise<SubscriptionProfile[]> => invoke("list_subscriptions"),
  importSubscription: (request: ImportSubscriptionRequest): Promise<SubscriptionProfile> => invoke("import_subscription", { request }),
  refreshSubscription: (profileId: string): Promise<SubscriptionProfile> => invoke("refresh_subscription", { profileId }),
  updateSubscriptionQuota: (request: UpdateSubscriptionQuotaRequest): Promise<SubscriptionProfile> => invoke("update_subscription_quota", { request }),
  deleteSubscription: (profileId: string): Promise<SubscriptionProfile[]> => invoke("delete_subscription", { profileId }),
  importSubscriptionNodes: (request: BatchImportNodesRequest): Promise<BatchImportNodesResult> => invoke("import_subscription_nodes", { request }),
  getCustomConfig: (): Promise<CustomConfig> => invoke("get_custom_config"),
  saveCustomConfig: (config: CustomConfig, expected: CustomConfig): Promise<CustomConfig> => invoke("save_custom_config", { config, expected }),
  composeClashConfig: (profileId?: string | null, config?: CustomConfig): Promise<ComposedConfigResult> =>
    invoke("compose_clash_config", {
      profileId: profileId ?? null,
      config: config ?? null,
    }),
  exportClashConfig: (request: ExportClashConfigRequest): Promise<MihomoApplyResult> => invoke("export_clash_config", { request }),
  engineStatus: (): Promise<EngineStatus> => invoke("engine_status"),
  engineInstallHelper: (): Promise<EngineStatus> => invoke("engine_install_helper"),
  engineUninstallHelper: (): Promise<EngineStatus> => invoke("engine_uninstall_helper"),
  engineStart: (profileId?: string | null): Promise<EngineStatus> => invoke("engine_start", { profileId: profileId ?? null }),
  engineStop: (): Promise<EngineStatus> => invoke("engine_stop"),
  engineSetMode: (mode: EngineMode): Promise<EngineStatus> => invoke("engine_set_mode", { mode }),
  engineSetTun: (enabled: boolean): Promise<EngineStatus> => invoke("engine_set_tun", { enabled }),
  engineSetSystemProxy: (enabled: boolean): Promise<EngineStatus> => invoke("engine_set_system_proxy", { enabled }),
  proxyCatalog: (): Promise<ProxyCatalog> => invoke("proxy_catalog"),
  proxySelect: (group: string, name: string): Promise<ProxyCatalog> => invoke("proxy_select", { group, name }),
  proxyTest: (group: string): Promise<ProxyCatalog> => invoke("proxy_test", { group }),
  proxyRules: (): Promise<LiveRule[] | null> => invoke("proxy_rules"),
  traceRoute: (host: string): Promise<RouteTrace> => invoke("trace_route", { host }),
  probeNodeExit: (name: string, fresh = false, host?: string): Promise<ExitIpDetail> => invoke("probe_node_exit", { name, fresh, host: host ?? null }),
  updateGeoData: (): Promise<void> => invoke("update_geo_data"),
  takeDeepLinkImport: (): Promise<DeepLinkImport | null> => invoke("take_deep_link_import"),
  webdavStatus: (): Promise<WebDavStatus> => invoke("webdav_status"),
  webdavSave: (url: string, username: string, password: string | null): Promise<WebDavStatus> => invoke("webdav_save", { url, username, password }),
  webdavBackup: (passphrase: string): Promise<WebDavStatus> => invoke("webdav_backup", { passphrase }),
  webdavRestore: (source: "latest" | "previous" | "legacy", passphrase: string): Promise<RestoreSummary> => invoke("webdav_restore", { source, passphrase }),
  lanAddress: (): Promise<string | null> => invoke("lan_address"),
  inspectRequest: (targetUrl: string, id: number): Promise<Sample> => invoke("inspect_request", { targetUrl, authorized: true, id }),
  stopInspection: (id: number): Promise<void> => invoke("stop_inspection", { id }),
  aiBridgeGrant: (enabled: boolean): Promise<AiBridgeStatus> => invoke("ai_bridge_grant", { enabled }),
  aiBridgeUndo: (checkpoint: string): Promise<AiBridgeStatus> => invoke("ai_bridge_undo", { checkpoint }),
  aiBridgeStatus: (): Promise<AiBridgeStatus> => invoke("ai_bridge_status"),
  aiBridgeSetEnabled: (enabled: boolean): Promise<AiBridgeStatus> => invoke("ai_bridge_set_enabled", { enabled }),
  aiBridgeInstall: (agent: string): Promise<string> => invoke("ai_bridge_install", { agent }),
  aiBridgeUninstall: (agent: string): Promise<string> => invoke("ai_bridge_uninstall", { agent }),
  proxyConnections: (): Promise<ConnectionsSnapshot> => invoke("proxy_connections"),
  proxyCloseConnection: (id: string): Promise<void> => invoke("proxy_close_connection", { id }),
  proxyCloseConnections: (targets: CloseTarget[]): Promise<CloseReport> => invoke("proxy_close_connections", { targets }),
  proxyCloseAllConnections: (): Promise<void> => invoke("proxy_close_all_connections"),
  proxyKernelLogs: (after: number, level: KernelLogLevel): Promise<KernelLogBatch> => invoke("proxy_kernel_logs", { after, level }),
};

export async function subscribeEvent<T>(event: string, handler: (payload: T) => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<T>(event, (ev) => handler(ev.payload), { target: { kind: "WebviewWindow", label: getCurrentWindow().label } });
}
