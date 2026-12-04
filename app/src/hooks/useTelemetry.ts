import { useCallback, useEffect, useRef, useState } from "react";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { detectBrowserPlatform } from "../lib/platform";
import { withNodeResult } from "../lib/nodeResults";
import { reorderNodesByIds } from "../lib/nodeOrder";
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
  type IpCareNodeState,
  type IpCareStatusEvent,
  type IpIntelKeysPatch,
  type IpIntelKeysStatus,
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

function useNodeResults<T>(activeId: string) {
  const [results, setResults] = useState(() => new Map<string, T>());
  const store = useCallback((id: string, value: T, initial = false) => {
    setResults((prev) => withNodeResult(prev, id, value, initial));
  }, []);
  return [results.get(activeId), store] as const;
}

export function useTelemetry(options?: UseTelemetryOptions) {
  const lightweight = options?.lightweight ?? false;

  const [nodes, setNodes] = useState<NodeConfig[]>([]);
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const isDemo = Boolean(settings?.demoMode || nodes.length === 0);
  const activeNode = isDemo ? DEMO_FALLBACK_NODE : nodes.find((n) => n.id === activeNodeId) ?? nodes[0];
  const [snapshot, storeSnapshot] = useNodeResults<TelemetrySnapshot>(activeNode.id);
  const [platformInfo, setPlatformInfo] = useState<PlatformInfo>(() => detectBrowserPlatform());
  const [aiProbes, setAiProbes] = useState<AiProbeResult[]>([]);
  const [leakResult, setLeakResult] = useState<LeakCheckResult | null>(null);
  const [auditReport, storeAudit] = useNodeResults<AuditReport>(activeNode.id);
  const [carrierQuality, storeCarrier] = useNodeResults<CarrierQualitySnapshot>(activeNode.id);
  const [wifiReport, setWifiReport] = useState<LocalWifiReport | null>(null);
  const [prevWifiReport, setPrevWifiReport] = useState<LocalWifiReport | null>(null);
  const [wifiProgress, setWifiProgress] = useState<WifiDiagProgress | null>(null);
  const [lastWifiFix, setLastWifiFix] = useState<WifiQuickFixResult | null>(null);
  const [ipCareState, storeIpCare] = useNodeResults<IpCareNodeState>(activeNode.id);
  const [intelKeysStatus, setIntelKeysStatus] = useState<IpIntelKeysStatus>({
    abuseipdbConfigured: false,
    ipqsConfigured: false,
  });
  const [history24h, storeHistory] = useNodeResults<HistoryBucket[]>(activeNode.id);
  const [isProbing, setIsProbing] = useState(false);
  const [isProbingCarriers, setIsProbingCarriers] = useState(false);
  const [isAuditing, setIsAuditing] = useNodeResults<boolean>(activeNode.id);
  const [isRunningIpCare, setIsRunningIpCare] = useNodeResults<boolean>(activeNode.id);
  const [isRunningWifiDiag, setIsRunningWifiDiag] = useState(false);
  const [isRunningWifiFix, setIsRunningWifiFix] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const reorderSeqRef = useRef(0);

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

  const hydrate = useCallback(async (signal: AbortSignal, received: Set<string>) => {
    if (!isTauriRuntime()) {
      const { DEMO_NODE, buildBrowserPreviewData } = await import("../lib/preview");
      if (signal.aborted) return;
      const preview = buildBrowserPreviewData();
      setNodes([DEMO_NODE]);
      setActiveNodeId(DEMO_NODE.id);
      storeSnapshot(DEMO_NODE.id, preview.snapshot);
      if (!lightweight) {
        setAiProbes(preview.probes);
        storeAudit(DEMO_NODE.id, preview.audit);
        storeCarrier(DEMO_NODE.id, preview.carrierQuality);
        setWifiReport(preview.wifiReport);
        storeIpCare(DEMO_NODE.id, preview.ipCareState);
        storeHistory(DEMO_NODE.id, preview.history24h);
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
        ipCareDailyCheck: true,
        launchAtLogin: false,
        inboxDir: "~/.local/share/clearpath/inbox",
        theme: readCachedTheme(),
      });
      return;
    }
    try {
      const [n, active, snap, cfg, pInfo, diag, keysStatus] = await Promise.all([
        api.listNodes(),
        api.getActiveNodeId(),
        api.getLatestTelemetry(),
        api.getSettings(),
        api.getPlatformInfo().catch(() => detectBrowserPlatform()),
        lightweight ? Promise.resolve(null) : api.getCachedDiagnostics(),
        lightweight
          ? Promise.resolve<IpIntelKeysStatus>({ abuseipdbConfigured: false, ipqsConfigured: false })
          : api
              .getIntelKeysStatus()
              .catch(() => ({ abuseipdbConfigured: false, ipqsConfigured: false })),
      ]);
      if (signal.aborted) return;
      if (!received.has("nodes")) setNodes(n);
      if (!received.has("active")) setActiveNodeId(active);
      if (!received.has("settings")) setSettings(cfg);
      setPlatformInfo(pInfo);
      if (!lightweight) {
        setIntelKeysStatus(keysStatus);
      }
      if (diag) {
        if (diag.aiProbes.length > 0) setAiProbes(diag.aiProbes);
        if (diag.leakResult) setLeakResult(diag.leakResult);
        if (diag.auditReport) storeAudit(diag.auditReport.nodeId, diag.auditReport, true);
        if (diag.carrierQuality) storeCarrier(diag.carrierQuality.nodeId, diag.carrierQuality, true);
        if (diag.wifiReport) setWifiReport(diag.wifiReport);
        if (diag.ipCareState?.latest) {
          storeIpCare(diag.ipCareState.latest.nodeId, diag.ipCareState, true);
        }
      }
      if (snap) {
        storeSnapshot(snap.nodeId, snap, true);
      }
    } catch {
      if (!signal.aborted) showToast("初始化遥测状态失败，请稍后重试");
    }
  }, [lightweight, showToast, storeAudit, storeCarrier, storeHistory, storeIpCare, storeSnapshot]);

  useEffect(() => {
    const lifecycle = new AbortController();
    const received = new Set<string>();
    const registrations: Promise<void>[] = [];
    const unlisteners: Array<() => void> = [];
    const register = (p: Promise<() => void>) => {
      registrations.push(p.then((unlisten) => {
        if (lifecycle.signal.aborted) {
          unlisten();
        } else {
          unlisteners.push(unlisten);
        }
      }).catch(() => {}));
    };

    register(
      subscribeEvent<TelemetrySnapshot>("cockpit://telemetry", (snap) => {
        storeSnapshot(snap.nodeId, snap);
      })
    );
    register(
      subscribeEvent<NodeConfig[]>("cockpit://nodes-updated", (updated) => {
        received.add("nodes");
        setNodes(updated);
      })
    );
    register(
      subscribeEvent<string | null>("cockpit://active-node-updated", (nextId) => {
        received.add("active");
        setActiveNodeId(nextId);
      })
    );
    register(
      subscribeEvent<AppSettings>("cockpit://settings-updated", (cfg) => {
        received.add("settings");
        setSettings(cfg);
      })
    );

    if (!lightweight) {
      register(
        subscribeEvent<NodeConfig>("cockpit://node-imported", (node) => {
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
          if (report) storeAudit(report.nodeId, report);
        })
      );
      register(
        subscribeEvent<AuditStatusEvent>("cockpit://audit-status", (status) => {
          if (status.nodeId) setIsAuditing(status.nodeId, status.running);
        })
      );
      register(
        subscribeEvent<CarrierQualitySnapshot | null>("cockpit://carrier-quality-updated", (quality) => {
          if (quality) storeCarrier(quality.nodeId, quality);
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
      register(
        subscribeEvent<IpCareNodeState | null>("cockpit://ip-care-updated", (next) => {
          if (next?.latest) storeIpCare(next.latest.nodeId, next);
        })
      );
      register(
        subscribeEvent<IpCareStatusEvent>("cockpit://ip-care-status", (status) => {
          if (status.nodeId) setIsRunningIpCare(status.nodeId, status.running);
        })
      );
    }

    void Promise.all(registrations).then(() => {
      if (!lifecycle.signal.aborted) void hydrate(lifecycle.signal, received);
    });

    return () => {
      lifecycle.abort();
      unlisteners.forEach((fn) => fn());
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, [hydrate, lightweight, showToast]);

  const selectNode = useCallback(
    async (id: string) => {
      if (isTauriRuntime()) {
        try {
          await api.setActiveNode(id);
        } catch {
          showToast("切换节点失败");
        }
      } else setActiveNodeId(id);
    },
    [showToast]
  );

  const addNode = useCallback(
    async (payload: HandoffPayload) => {
      const created = await api.upsertNode(payload);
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

  const reorderNodes = useCallback(
    async (orderedIds: string[]) => {
      const seq = ++reorderSeqRef.current;
      setNodes((prev) => reorderNodesByIds(prev, orderedIds));
      if (!isTauriRuntime()) return;
      try {
        const saved = await api.reorderNodes(orderedIds);
        if (seq === reorderSeqRef.current) {
          setNodes(saved);
        }
      } catch {
        if (seq === reorderSeqRef.current) {
          const restored = await api.listNodes().catch(() => null);
          if (restored && seq === reorderSeqRef.current) {
            setNodes(restored);
          }
          showToast("调整节点顺序失败");
        }
      }
    },
    [showToast]
  );

  const loadHistory24h = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const buckets = await api.getHistory24h(activeNode.id);
      storeHistory(activeNode.id, buckets);
    } catch {
      // Ignore transient history read error
    }
  }, [activeNode.id, storeHistory]);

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
      if (!result || result.nodeId !== activeNodeIdRef.current) return;
      storeCarrier(result.nodeId, result);
      showToast(result?.error ? "三网探测遇到异常，请查看提示" : "三网回程延迟与丢包采样已更新");
    } catch {
      showToast("三网探测调用失败");
    } finally {
      setIsProbingCarriers(false);
    }
  }, [showToast]);

  const runAudit = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const id = activeNode.id;
    setIsAuditing(id, true);
    try {
      const report = await api.runSshAudit(id);
      storeAudit(report.nodeId, report);
      if (report.nodeId !== activeNodeIdRef.current) return;
      showToast(report.error ? "SSH 体检未完成，请查看详情" : `VPS 内核深度体检得分 ${report.score}/100`);
    } catch {
      if (id === activeNodeIdRef.current) showToast("SSH 体检调用失败");
    } finally {
      setIsAuditing(id, false);
    }
  }, [activeNode.id, showToast, setIsAuditing, storeAudit]);

  const runIpCare = useCallback(async () => {
    if (!isTauriRuntime()) {
      showToast("预览模式下已展示 IP 纯净度养护示例");
      return;
    }
    const id = activeNode.id;
    setIsRunningIpCare(id, true);
    try {
      const next = await api.runIpCare(id);
      storeIpCare(next.latest?.nodeId ?? id, next);
      if ((next.latest?.nodeId ?? id) !== activeNodeIdRef.current) return;
      const rep = next.latest;
      if (!rep) {
        showToast("IP 纯净度体检未返回报告，请稍后重试");
      } else if (rep.error) {
        showToast(`IP 纯净度体检异常：${rep.error}`);
      } else if (rep.googleRadar.status === "cn_locked") {
        showToast(`IP 体检完成：${rep.score}/100（检测到 Google 送中，建议立即纠偏）`);
      } else if (rep.dnsblListed > 0) {
        showToast(`IP 体检完成：${rep.score}/100（命中 ${rep.dnsblListed} 项黑名单）`);
      } else {
        showToast(`IP 纯净度体检完成：${rep.score}/100`);
      }
    } catch (err) {
      if (id === activeNodeIdRef.current) showToast(typeof err === "string" ? `IP 体检失败：${err}` : "IP 纯净度体检调用失败");
    } finally {
      setIsRunningIpCare(id, false);
    }
  }, [activeNode.id, showToast, setIsRunningIpCare, storeIpCare]);

  const saveIntelKeys = useCallback(
    async (patch: IpIntelKeysPatch) => {
      if (!isTauriRuntime()) {
        setIntelKeysStatus((prev) => ({
          abuseipdbConfigured:
            patch.abuseipdbKey !== undefined
              ? Boolean(patch.abuseipdbKey && patch.abuseipdbKey.trim().length > 0)
              : prev.abuseipdbConfigured,
          ipqsConfigured:
            patch.ipqsKey !== undefined
              ? Boolean(patch.ipqsKey && patch.ipqsKey.trim().length > 0)
              : prev.ipqsConfigured,
        }));
        showToast("预览模式：已更新 Key 配置状态，未写入文件");
        return true;
      }
      try {
        const updated = await api.saveIntelKeys(patch);
        setIntelKeysStatus(updated);
        const hasSet = Boolean(
          (patch.abuseipdbKey && patch.abuseipdbKey.trim()) ||
            (patch.ipqsKey && patch.ipqsKey.trim())
        );
        showToast(hasSet ? "API Key 已保存至本地，文件仅当前用户可访问" : "已清除 API Key");
        return true;
      } catch (err) {
        showToast(typeof err === "string" ? err : "保存 API Key 失败");
        return false;
      }
    },
    [showToast]
  );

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
      if (!isTauriRuntime()) {
        setSettings((prev) => (prev ? { ...prev, ...patch } : prev));
        showToast("偏好设置已更新");
        return;
      }
      try {
        await api.updateSettings(patch);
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

  return {
    nodes,
    activeNode,
    activeNodeId,
    isDemo,
    theme,
    platformInfo,
    snapshot: snapshot ?? null,
    settings,
    aiProbes,
    leakResult,
    auditReport: auditReport ?? null,
    carrierQuality: carrierQuality ?? null,
    wifiReport,
    prevWifiReport,
    wifiProgress,
    lastWifiFix,
    ipCareState: ipCareState ?? null,
    intelKeysStatus,
    history24h: history24h ?? [],
    isProbing,
    isProbingCarriers,
    isAuditing: isAuditing ?? false,
    isRunningIpCare: isRunningIpCare ?? false,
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
    refreshNow: async () => {
      if (isTauriRuntime()) {
        const s = await api.triggerRefresh();
        if (s) storeSnapshot(s.nodeId, s);
      }
    },
  };
}
