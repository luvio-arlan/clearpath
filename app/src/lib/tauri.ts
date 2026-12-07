import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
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
  LocalWifiReport,
  NodeConfig,
  PlatformInfo,
  StabilityRange,
  StabilityReport,
  TelemetrySnapshot,
  WifiFixAction,
  WifiQuickFixResult,
} from "../types/telemetry";

export const isTauriRuntime = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const api = {
  listNodes: (): Promise<NodeConfig[]> => invoke("list_nodes"),
  getRecentLogs: (limit?: number): Promise<string[]> => invoke("get_recent_logs", { limit: limit ?? null }),
  getActiveNodeId: (): Promise<string | null> => invoke("get_active_node_id"),
  setActiveNode: (nodeId: string): Promise<void> => invoke("set_active_node", { nodeId }),
  detectCurrentExitNode: (): Promise<DetectedExitNode> => invoke("detect_current_exit_node"),
  upsertNode: (payload: HandoffPayload): Promise<NodeConfig> => invoke("upsert_node", { payload }),
  deleteNode: (nodeId: string): Promise<NodeConfig[]> => invoke("delete_node", { nodeId }),
  reorderNodes: (nodeIds: string[]): Promise<NodeConfig[]> => invoke("reorder_nodes", { nodeIds }),
  getLatestTelemetry: (): Promise<TelemetrySnapshot | null> => invoke("get_latest_telemetry"),
  getCachedDiagnostics: (): Promise<CachedDiagnostics> => invoke("get_cached_diagnostics"),
  getHistory24h: (nodeId?: string): Promise<HistoryBucket[]> =>
    invoke("get_history_24h", { nodeId: nodeId ?? null }),
  getStabilityReport: (nodeId?: string, range: StabilityRange = "24h"): Promise<StabilityReport> =>
    invoke("get_stability_report", { nodeId: nodeId ?? null, range }),
  triggerRefresh: (): Promise<TelemetrySnapshot | null> => invoke("trigger_refresh"),
  probeAiEndpoints: (): Promise<AiProbeResult[]> => invoke("probe_ai_endpoints_cmd"),
  probeCarrierQuality: (): Promise<CarrierQualitySnapshot | null> =>
    invoke("probe_carrier_quality_cmd"),
  runLeakCheck: (): Promise<LeakCheckResult> => invoke("run_leak_check_cmd"),
  runSshAudit: (nodeId?: string): Promise<AuditReport> =>
    invoke("run_ssh_audit_cmd", { nodeId: nodeId ?? null }),
  runIpCare: (nodeId?: string): Promise<IpCareNodeState> =>
    invoke("run_ip_care_cmd", { nodeId: nodeId ?? null }),
  getIntelKeysStatus: (): Promise<IpIntelKeysStatus> => invoke("get_intel_keys_status"),
  saveIntelKeys: (patch: IpIntelKeysPatch): Promise<IpIntelKeysStatus> =>
    invoke("save_intel_keys", { patch }),
  runLocalWifiDiag: (includeSpeedTest: boolean): Promise<LocalWifiReport> =>
    invoke("run_local_wifi_diag_cmd", { includeSpeedTest }),
  runWifiSafeFix: (action: WifiFixAction): Promise<WifiQuickFixResult> =>
    invoke("run_wifi_safe_fix_cmd", { action }),
  getSettings: (): Promise<AppSettings> => invoke("get_settings"),
  updateSettings: (patch: AppSettingsPatch): Promise<AppSettings> =>
    invoke("update_settings", { patch }),
  getPlatformInfo: (): Promise<PlatformInfo> => invoke("get_platform_info"),
  checkGitHubRelease: (): Promise<GitHubReleaseInfo> => invoke("check_github_release_cmd"),
  prepareForUpdate: (): Promise<void> => invoke("prepare_for_update"),
  openMainWindow: (): Promise<void> => invoke("open_main_window"),
  openMainTab: (tab: string): Promise<void> => invoke("open_main_tab", { tab }),
  collapseToTray: (): Promise<void> => invoke("collapse_to_tray"),
  hidePopover: (): Promise<void> => invoke("hide_popover"),
  quitApp: (): Promise<void> => invoke("quit_app"),
};

export async function subscribeEvent<T>(
  event: string,
  handler: (payload: T) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<T>(event, (ev) => handler(ev.payload));
}
