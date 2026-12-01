import { useCallback, useEffect, useRef, useState } from "react";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { detectBrowserPlatform } from "../lib/platform";
import { applyTheme, normalizeTheme, readCachedTheme, type ThemeId } from "../lib/theme";
import {
  DEMO_NODE_ID,
  type AiProbeResult,
  type AppSettings,
  type AppSettingsPatch,
  type AuditReport,
  type AuditStatusEvent,
  type CarrierQualitySnapshot,
  type HandoffPayload,
  type HistoryBucket,
  type LeakCheckResult,
  type LocalWifiReport,
  type NodeConfig,
  type PlatformInfo,
  type TelemetrySnapshot,
  type WifiDiagProgress,
  type WifiFixAction,
  type WifiQuickFixResult,
} from "../types/telemetry";

interface UseTelemetryOptions {
  /** Skip diagnostics hydration and diagnostics-only event listeners (used by tray popover/menu). */
  lightweight?: boolean;
}

const DEMO_FALLBACK_NODE: NodeConfig = {
  id: DEMO_NODE_ID,
  name: "🇺🇸 Los Angeles · Dual ISP",
  flag: "🇺🇸",
  city: "Los Angeles",
  ispTag: "Dual ISP 9929",
  host: "38.55.142.88",
  vlessPort: 443,
  panelUrl: "http://38.55.142.88:2053/demo",
  panelUsername: "admin",
  subUrl: "http://38.55.142.88:2096/sub/demo7a9f2c8e1b4d",
  mihomoSubUrl: "http://38.55.142.88:2096/mihomo/demo7a9f2c8e1b4d",
  sshPort: 22,
  sshUser: "root",
  realityTarget: "www.cisco.com",
  monthlyTotalGb: 2000,
  resetDay: 25,
  createdAt: "",
  source: "demo",
};

export function useTelemetry(options?: UseTelemetryOptions) {
  const lightweight = options?.lightweight ?? false;

  const [nodes, setNodes] = useState<NodeConfig[]>([]);
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<TelemetrySnapshot | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [platformInfo, setPlatformInfo] = useState<PlatformInfo>(() => detectBrowserPlatform());
  const [aiProbes, setAiProbes] = useState<AiProbeResult[]>([]);
  const [leakResult, setLeakResult] = useState<LeakCheckResult | null>(null);
  const [auditReport, setAuditReport] = useState<AuditReport | null>(null);
  const [carrierQuality, setCarrierQuality] = useState<CarrierQualitySnapshot | null>(null);
  const [wifiReport, setWifiReport] = useState<LocalWifiReport | null>(null);
  const [prevWifiReport, setPrevWifiReport] = useState<LocalWifiReport | null>(null);
  const [wifiProgress, setWifiProgress] = useState<WifiDiagProgress | null>(null);
  const [lastWifiFix, setLastWifiFix] = useState<WifiQuickFixResult | null>(null);
  const [history24h, setHistory24h] = useState<HistoryBucket[]>([]);
  const [isProbing, setIsProbing] = useState(false);
  const [isProbingCarriers, setIsProbingCarriers] = useState(false);
  const [isAuditing, setIsAuditing] = useState(false);
  const [isRunningWifiDiag, setIsRunningWifiDiag] = useState(false);
  const [isRunningWifiFix, setIsRunningWifiFix] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const isDemo = Boolean(settings?.demoMode || nodes.length === 0);
  const activeNode: NodeConfig = isDemo
    ? DEMO_FALLBACK_NODE
    : nodes.find((n) => n.id === activeNodeId) ?? nodes[0] ?? DEMO_FALLBACK_NODE;
  const activeNodeIdRef = useRef<string>(activeNode.id);
  activeNodeIdRef.current = activeNode.id;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  const hydrate = useCallback(async () => {
    if (!isTauriRuntime()) {
      const params = new URLSearchParams(window.location.search);
      const urlTheme = params.get("theme") === "obsidian" ? "obsidian" : "titanium";
      const { DEMO_NODE, buildBrowserPreviewData } = await import("../lib/preview");
      const preview = buildBrowserPreviewData();
      setNodes([DEMO_NODE]);
      setActiveNodeId(DEMO_NODE.id);
      setSnapshot(preview.snapshot);
      if (!lightweight) {
        setAiProbes(preview.probes);
        setAuditReport(preview.audit);
        setCarrierQuality(preview.carrierQuality);
        setWifiReport(preview.wifiReport);
        setHistory24h(preview.history24h);
        setLeakResult({
          exitIpv4: "38.55.142.88",
          ipv6Leak: false,
          matchesVpsIp: true,
          checkedAt: new Date().toISOString(),
        });
      }
      setPlatformInfo(detectBrowserPlatform());
      setSettings({
        trayDisplay: "speed-rtt",
        pollActiveSecs: 2,
        pollIdleSecs: 15,
        demoMode: false,
        autoCheckUpdates: true,
        launchAtLogin: false,
        inboxDir: "~/.local/share/native-isp-vps/inbox",
        theme: urlTheme,
      });
      return;
    }
    try {
      const [n, active, snap, cfg, pInfo, diag] = await Promise.all([
        api.listNodes(),
        api.getActiveNodeId(),
        api.getLatestTelemetry(),
        api.getSettings(),
        api.getPlatformInfo().catch(() => detectBrowserPlatform()),
        lightweight ? Promise.resolve(null) : api.getCachedDiagnostics(),
      ]);
      setNodes(n);
      setActiveNodeId(active);
      setSettings(cfg);
      setPlatformInfo(pInfo);
      const resolvedActiveId =
        cfg.demoMode || n.length === 0
          ? DEMO_NODE_ID
          : n.find((item) => item.id === active)?.id ?? n[0]?.id ?? DEMO_NODE_ID;
      if (diag) {
        if (diag.aiProbes.length > 0) setAiProbes(diag.aiProbes);
        if (diag.leakResult) setLeakResult(diag.leakResult);
        if (diag.auditReport) setAuditReport(diag.auditReport);
        if (diag.carrierQuality && diag.carrierQuality.nodeId === resolvedActiveId) {
          setCarrierQuality(diag.carrierQuality);
        }
        if (diag.wifiReport) setWifiReport(diag.wifiReport);
      }
      if (snap) {
        setSnapshot(snap);
      }
    } catch {
      showToast("初始化遥测状态失败，请稍后重试");
    }
  }, [lightweight, showToast]);

  useEffect(() => {
    hydrate();

    let cancelled = false;
    const unlisteners: Array<() => void> = [];
    const register = (p: Promise<() => void>) => {
      p.then((unlisten) => {
        if (cancelled) {
          unlisten();
        } else {
          unlisteners.push(unlisten);
        }
      }).catch(() => {});
    };

    register(
      subscribeEvent<TelemetrySnapshot>("cockpit://telemetry", (snap) => {
        setSnapshot(snap);
      })
    );
    register(
      subscribeEvent<NodeConfig[]>("cockpit://nodes-updated", (updated) => {
        setNodes(updated);
      })
    );
    register(
      subscribeEvent<string | null>("cockpit://active-node-updated", (nextId) => {
        setActiveNodeId(nextId);
      })
    );
    register(
      subscribeEvent<AppSettings>("cockpit://settings-updated", (cfg) => {
        setSettings(cfg);
      })
    );

    if (!lightweight) {
      register(
        subscribeEvent<NodeConfig>("cockpit://node-imported", (node) => {
          setActiveNodeId(node.id);
          showToast(`已自动纳管新节点：${node.name}`);
        })
      );
      register(
        subscribeEvent<AiProbeResult[]>("cockpit://ai-probes-updated", (probes) => {
          setAiProbes(probes);
        })
      );
      register(
        subscribeEvent<LeakCheckResult>("cockpit://leak-updated", (leak) => {
          setLeakResult(leak);
        })
      );
      register(
        subscribeEvent<AuditReport | null>("cockpit://audit-updated", (report) => {
          setAuditReport(report);
        })
      );
      register(
        subscribeEvent<AuditStatusEvent>("cockpit://audit-status", (status) => {
          setIsAuditing(status.running);
        })
      );
      register(
        subscribeEvent<CarrierQualitySnapshot | null>("cockpit://carrier-quality-updated", (quality) => {
          if (quality && quality.nodeId !== activeNodeIdRef.current) return;
          setCarrierQuality(quality);
        })
      );
      register(
        subscribeEvent<LocalWifiReport>("cockpit://wifi-diag-updated", (report) => {
          setWifiReport(report);
        })
      );
      register(
        subscribeEvent<WifiDiagProgress>("cockpit://wifi-diag-progress", (progress) => {
          setWifiProgress(progress);
        })
      );
    }

    return () => {
      cancelled = true;
      unlisteners.forEach((fn) => fn());
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, [hydrate, lightweight, showToast]);

  const selectNode = useCallback(
    async (id: string) => {
      setActiveNodeId(id);
      if (isTauriRuntime()) {
        try {
          await api.setActiveNode(id);
        } catch {
          showToast("切换节点失败");
        }
      }
    },
    [showToast]
  );

  const addNode = useCallback(
    async (payload: HandoffPayload) => {
      const created = await api.upsertNode(payload);
      setActiveNodeId(created.id);
      showToast(`节点已安全保存至本地 0600 凭据库：${created.name}`);
      return created;
    },
    [showToast]
  );

  const removeNode = useCallback(
    async (id: string) => {
      try {
        const updated = await api.deleteNode(id);
        setNodes(updated);
        showToast("已移除节点并清理本地凭据");
      } catch {
        showToast("移除节点失败");
      }
    },
    [showToast]
  );

  const loadHistory24h = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const buckets = await api.getHistory24h(activeNodeId ?? undefined);
      setHistory24h(buckets);
    } catch {
      // Ignore transient history read error
    }
  }, [activeNodeId]);

  const runFullProbe = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setIsProbing(true);
    try {
      const [probes, leak] = await Promise.all([api.probeAiEndpoints(), api.runLeakCheck()]);
      setAiProbes(probes);
      setLeakResult(leak);
      await api.triggerRefresh();
      showToast("端到端 AI 连通性与防泄露验真完成");
    } catch {
      showToast("验真测速执行失败，请检查网络连接");
    } finally {
      setIsProbing(false);
    }
  }, [showToast]);

  const runCarrierProbe = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setIsProbingCarriers(true);
    try {
      const result = await api.probeCarrierQuality();
      if (result && result.nodeId === activeNodeIdRef.current) {
        setCarrierQuality(result);
      }
      showToast(result?.error ? "三网探测遇到异常，请查看提示" : "三网回程延迟与丢包采样已更新");
    } catch {
      showToast("三网探测调用失败");
    } finally {
      setIsProbingCarriers(false);
    }
  }, [showToast]);

  const runAudit = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setIsAuditing(true);
    try {
      const report = await api.runSshAudit(activeNodeId ?? undefined);
      setAuditReport(report);
      showToast(report.error ? "SSH 体检未完成，请查看详情" : `VPS 内核深度体检得分 ${report.score}/100`);
    } catch {
      showToast("SSH 体检调用失败");
    } finally {
      setIsAuditing(false);
    }
  }, [activeNodeId, showToast]);

  const runWifiDiag = useCallback(
    async (includeSpeedTest: boolean) => {
      if (!isTauriRuntime()) {
        showToast("预览模式下已展示 Wi-Fi 深度体检示例");
        return;
      }
      setIsRunningWifiDiag(true);
      setWifiProgress({
        running: true,
        mode: includeSpeedTest ? "deep" : "quick",
        stepIndex: 1,
        totalSteps: includeSpeedTest ? 5 : 4,
        percent: 8,
        stageLabel: "正在初始化严格串行 Wi-Fi 诊断引擎...",
        detail: "保证单通道串行采样，零并发互扰 · AI 风控零改动",
      });
      try {
        const report = await api.runLocalWifiDiag(includeSpeedTest);
        setWifiReport(report);
        showToast(
          report.error
            ? "Wi-Fi 体检遇到异常，请查看提示"
            : `本机 Wi-Fi 串行体检完成：${report.score}/100 分（TUN 零改动）`
        );
      } catch {
        showToast("本机 Wi-Fi 体检调用失败");
      } finally {
        setIsRunningWifiDiag(false);
        setWifiProgress((prev) => (prev ? { ...prev, running: false, percent: 100 } : null));
      }
    },
    [showToast]
  );

  const runWifiSafeFix = useCallback(
    async (action: WifiFixAction) => {
      if (!isTauriRuntime()) {
        showToast("预览模式下已演示零风控自动调优");
        return;
      }
      setIsRunningWifiFix(true);
      if (wifiReport) {
        setPrevWifiReport(wifiReport);
      }
      setWifiProgress({
        running: true,
        mode: "tune",
        stepIndex: 1,
        totalSteps: action === "auto_tune_all" ? 4 : 1,
        percent: 12,
        stageLabel: action === "auto_tune_all" ? "正在启动一键零风控自动调优..." : "正在执行零风控单项优化...",
        detail: "全程不关 TUN、不改代理节点与系统 DNS",
      });
      try {
        const res = await api.runWifiSafeFix(action);
        setLastWifiFix(res);
        showToast(res.message);
        const fresh = await api.runLocalWifiDiag(false);
        setWifiReport(fresh);
      } catch (err) {
        showToast(typeof err === "string" ? err : "快捷修复执行失败");
      } finally {
        setIsRunningWifiFix(false);
        setWifiProgress((prev) => (prev ? { ...prev, running: false, percent: 100 } : null));
      }
    },
    [showToast, wifiReport]
  );

  const saveSettings = useCallback(
    async (patch: AppSettingsPatch) => {
      // Functional merge + patch IPC: quick successive toggles never resend stale fields.
      setSettings((prev) => (prev ? { ...prev, ...patch } : prev));
      if (!isTauriRuntime()) {
        showToast("偏好设置已更新");
        return;
      }
      try {
        const saved = await api.updateSettings(patch);
        setSettings(saved);
        showToast("偏好设置已更新");
      } catch {
        showToast("保存偏好设置失败");
      }
    },
    [showToast]
  );

  const theme: ThemeId = settings ? normalizeTheme(settings.theme) : readCachedTheme();

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const activeCarrierQuality =
    carrierQuality && carrierQuality.nodeId === activeNode.id ? carrierQuality : null;

  return {
    nodes,
    activeNode,
    activeNodeId,
    isDemo,
    theme,
    platformInfo,
    snapshot,
    settings,
    aiProbes,
    leakResult,
    auditReport,
    carrierQuality: activeCarrierQuality,
    wifiReport,
    prevWifiReport,
    wifiProgress,
    lastWifiFix,
    history24h,
    isProbing,
    isProbingCarriers,
    isAuditing,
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
    runWifiDiag,
    runWifiSafeFix,
    saveSettings,
    refreshNow: async () => {
      if (isTauriRuntime()) {
        const s = await api.triggerRefresh();
        if (s) setSnapshot(s);
      }
    },
  };
}
