import { useCallback, useEffect, useRef, useState } from "react";
import { api, browserPreview, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { detectBrowserPlatform } from "../lib/platform";
import { startPendingJob } from "../lib/pendingJobs";
import { subscribeVisible } from "../lib/visibility";
import { createTelemetryStores, isFullSnapshot, replaySnapshot } from "../lib/nodeResults";
import { useNodeResults, useNodeSnapshot } from "./useNodeResults";
import { useWifiDiagnostics } from "./useWifiDiagnostics";
import { renameNodeInList, reorderNodesByIds } from "../lib/nodeOrder";
import { applyAppearance, normalizeGlassTransparency, normalizeTheme, readCachedGlassTransparency, readCachedTheme, type ThemeId } from "../lib/theme";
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
  type LocalWifiReport,
  type LeakCheckResult,
  type NodeConfig,
  type PlatformInfo,
  type ProxySnapshot,
  type WifiDiagProgress,
} from "../types/telemetry";
import { recover, reportError } from "../lib/report";

interface UseTelemetryOptions {
  lightweight?: boolean;
  deferSnapshot?: boolean;
}

const DEMO_FALLBACK_NODE: NodeConfig = {
  id: DEMO_NODE_ID,
  name: "🇺🇸 Los Angeles · Dual ISP",
  flag: "🇺🇸",
  city: "Los Angeles",
  ispTag: "Dual ISP 9929",
  host: "203.0.113.88",
  vlessPort: 443,
  panelUrl: "http://203.0.113.88:2053/demo",
  panelUsername: "admin",
  subUrl: "http://203.0.113.88:2096/sub/demo7a9f2c8e1b4d",
  mihomoSubUrl: "http://203.0.113.88:2096/mihomo/demo7a9f2c8e1b4d",
  sshPort: 22,
  sshUser: "root",
  realityTarget: "www.cisco.com",
  monthlyTotalGb: 2000,
  resetDay: 25,
  createdAt: "",
  source: "demo",
};

const auditTime = (report: AuditReport) => Date.parse(report.checkedAt);
const carrierTime = (quality: CarrierQualitySnapshot) => quality.updatedAt;
const ipCareTime = (state: IpCareNodeState) => state.latest?.checkedAtMs ?? 0;

export function useTelemetry(options?: UseTelemetryOptions) {
  const lightweight = options?.lightweight ?? false;
  const [deleted] = useState(() => new Set<string>());
  const jobs = useRef(new Map<string, symbol>());
  const hasPendingJobs = useCallback(() => jobs.current.size > 0, []);
  const activeGeneration = useRef(0);
  const selectedId = useRef<string | null>(null);
  const settingsDemoRef = useRef(false);
  const aiRevision = useRef(0);
  const leakRevision = useRef(0);

  const [nodesLoading, setNodesLoading] = useState(true);
  const [nodes, setNodes] = useState<NodeConfig[]>([]);
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const isDemo = Boolean(settings?.demoMode || nodes.length === 0);
  const activeNode = isDemo ? DEMO_FALLBACK_NODE : (nodes.find((n) => n.id === activeNodeId) ?? nodes[0] ?? DEMO_FALLBACK_NODE);
  const reading = useRef(false);
  const pauseIfUnused = useCallback(() => {
    if (!lightweight && isTauriRuntime() && !reading.current && !document.hidden) {
      void api.pauseTelemetry().catch(reportError("telemetry.pause"));
    }
  }, [lightweight]);
  const [snapshots] = useState(() =>
    createTelemetryStores(deleted, (proxyOnly, store, beginRead) => {
      reading.current = true;
      let received = 0;
      const subscription = subscribeVisible<ProxySnapshot>(
        (receive) => subscribeEvent("cockpit://telemetry", receive),
        (snap) => {
          if (!proxyOnly && !isFullSnapshot(snap)) return;
          received++;
          store(snap.nodeId, snap);
        },
        (_, active) => {
          if (!isTauriRuntime()) return;
          const initial = received;
          const publish = beginRead();
          const read = lightweight
            ? api.getLatestTelemetry()
            : replaySnapshot(
                () => api.getLatestTelemetry(proxyOnly),
                () => active() && received === initial,
              );
          void read
            .then((snap) => {
              if (snap && active()) publish(snap.nodeId, snap);
            })
            .catch(reportError("telemetry.resume"));
        },
        reportError("telemetry.subscribe"),
        lightweight ? null : document,
      );
      return () => {
        reading.current = false;
        subscription.stop();
        pauseIfUnused();
      };
    }),
  );
  const { store: storeSnapshot, remove: clearSnapshot } = snapshots;
  const snapshot = useNodeSnapshot(snapshots.full, options?.deferSnapshot ? null : activeNode.id);
  useEffect(() => {
    if (lightweight || !isTauriRuntime()) return;
    pauseIfUnused();
    document.addEventListener("visibilitychange", pauseIfUnused);
    return () => document.removeEventListener("visibilitychange", pauseIfUnused);
  }, [lightweight, pauseIfUnused]);
  const [platformInfo, setPlatformInfo] = useState<PlatformInfo>(() => detectBrowserPlatform());
  const [aiProbes, setAiProbes] = useState<AiProbeResult[]>([]);
  const [leakResult, setLeakResult] = useState<LeakCheckResult | null>(null);
  const [auditReport, storeAudit, clearAudit] = useNodeResults(activeNode.id, deleted, auditTime);
  const [carrierQuality, storeCarrier, clearCarrier] = useNodeResults(activeNode.id, deleted, carrierTime);
  const [ipCareState, storeIpCare, clearIpCare] = useNodeResults(activeNode.id, deleted, ipCareTime);
  const [intelKeysStatus, setIntelKeysStatus] = useState<IpIntelKeysStatus>({
    abuseipdbConfigured: false,
    ipqsConfigured: false,
  });
  const [history24h, storeHistory, clearHistory] = useNodeResults<HistoryBucket[]>(activeNode.id, deleted);
  const [isProbing, setIsProbing] = useState(false);
  const [isProbingCarriers, setIsProbingCarriers] = useState(false);
  const [auditRunning, setAuditRunning, clearAuditRunning] = useNodeResults<boolean>(activeNode.id, deleted);
  const [ipCareRunning, setIpCareRunning, clearIpCareRunning] = useNodeResults<boolean>(activeNode.id, deleted);
  const [isAuditing, setIsAuditing, clearAuditing] = useNodeResults<boolean>(activeNode.id, deleted);
  const [isRunningIpCare, setIsRunningIpCare, clearRunningIpCare] = useNodeResults<boolean>(activeNode.id, deleted);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const reorderSeqRef = useRef(0);

  const activeNodeIdRef = useRef(activeNode.id);
  activeNodeIdRef.current = activeNode.id;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
      toastTimerRef.current = null;
    }, 3200);
  }, []);
  const wifi = useWifiDiagnostics(jobs, showToast);
  const { beginHydrate: beginWifiHydrate, setReport: setWifiReport, receive: receiveWifi, setProgress: setWifiProgress } = wifi;

  const hydrate = useCallback(
    async (signal: AbortSignal, received: Set<string>) => {
      if (!isTauriRuntime()) {
        const { DEMO_NODE, buildBrowserPreviewData } = await browserPreview();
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
          setLeakResult(preview.leakResult);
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
          glassTransparency: readCachedGlassTransparency(),
        });
        return;
      }
      if (!lightweight) {
        const ai = aiRevision.current;
        const leak = leakRevision.current;
        const hydrateWifi = beginWifiHydrate();
        void api
          .getCachedDiagnostics()
          .then((diag) => {
            if (signal.aborted || !diag) return;
            if (!received.has("aiProbes") && aiRevision.current === ai) setAiProbes(diag.aiProbes);
            if (!received.has("leak") && leakRevision.current === leak) setLeakResult(diag.leakResult ?? null);
            if (!received.has("wifiReport")) hydrateWifi(diag.wifiReport ?? null);
            if (diag.auditReport) storeAudit(diag.auditReport.nodeId, diag.auditReport, true);
            if (diag.carrierQuality) storeCarrier(diag.carrierQuality.nodeId, diag.carrierQuality, true);
            if (diag.ipCareState?.latest) storeIpCare(diag.ipCareState.latest.nodeId, diag.ipCareState, true);
          })
          .catch(reportError("telemetry.hydrate"));
        void api
          .getIntelKeysStatus()
          .then((status) => {
            if (!signal.aborted) setIntelKeysStatus(status);
          })
          .catch(reportError("telemetry.subscribe"));
      }
      void api
        .getSettings()
        .then((cfg) => {
          if (signal.aborted || received.has("settings")) return;
          settingsDemoRef.current = cfg.demoMode;
          setSettings(cfg);
        })
        .catch(() => {
          if (!signal.aborted && !received.has("settings")) showToast("载入偏好失败，已暂停自动检查更新");
        });
      try {
        const [n, active, pInfo] = await Promise.all([api.listNodes(), api.getActiveNodeId(), api.getPlatformInfo().catch(() => detectBrowserPlatform())]);
        if (signal.aborted) return;
        if (!received.has("nodes")) setNodes(n);
        if (!received.has("active")) {
          selectedId.current = active;
          setActiveNodeId(active);
        }
        setPlatformInfo(pInfo);
      } catch {
        if (!signal.aborted) showToast("初始化遥测状态失败，请稍后重试");
      }
    },
    [beginWifiHydrate, lightweight, setWifiReport, showToast, storeAudit, storeCarrier, storeHistory, storeIpCare, storeSnapshot],
  );

  useEffect(() => {
    const lifecycle = new AbortController();
    const received = new Set<string>();
    const registrations: Promise<void>[] = [];
    const unlisteners: Array<() => void> = [];
    const register = (p: Promise<() => void>) => {
      registrations.push(
        p
          .then((unlisten) => {
            if (lifecycle.signal.aborted) {
              unlisten();
            } else {
              unlisteners.push(unlisten);
            }
          })
          .catch(reportError("telemetry.subscribe")),
      );
    };

    register(
      subscribeEvent<NodeConfig[]>("cockpit://nodes-updated", (updated) => {
        received.add("nodes");
        setNodes(updated);
      }),
    );
    register(
      subscribeEvent<string | null>("cockpit://active-node-updated", (nextId) => {
        received.add("active");
        if (selectedId.current !== nextId) {
          selectedId.current = nextId;
          activeGeneration.current++;
          received.add("leak");
          setLeakResult((previous) => (previous?.nodeId === nextId ? previous : null));
        }
        setActiveNodeId(nextId);
      }),
    );
    register(
      subscribeEvent<AppSettings>("cockpit://settings-updated", (cfg) => {
        received.add("settings");
        if (cfg.demoMode !== settingsDemoRef.current) {
          settingsDemoRef.current = cfg.demoMode;
          activeGeneration.current++;
          received.add("leak");
          setLeakResult(null);
        }
        setSettings(cfg);
      }),
    );

    if (!lightweight) {
      register(
        subscribeEvent<NodeConfig>("cockpit://node-imported", (node) => {
          showToast(`已自动纳管新节点：${node.name}`);
        }),
      );
      register(
        subscribeEvent<AiProbeResult[]>("cockpit://ai-probes-updated", (probes) => {
          received.add("aiProbes");
          aiRevision.current++;
          setAiProbes(probes);
        }),
      );
      register(
        subscribeEvent<LeakCheckResult | null>("cockpit://leak-updated", (leak) => {
          received.add("leak");
          leakRevision.current++;
          if (!leak?.nodeId || !deleted.has(leak.nodeId)) setLeakResult(leak);
        }),
      );
      register(
        subscribeEvent<AuditReport | null>("cockpit://audit-updated", (report) => {
          if (report) storeAudit(report.nodeId, report);
        }),
      );
      register(
        subscribeEvent<AuditStatusEvent>("cockpit://audit-status", (status) => {
          if (status.nodeId) setAuditRunning(status.nodeId, status.running);
        }),
      );
      register(
        subscribeEvent<CarrierQualitySnapshot | null>("cockpit://carrier-quality-updated", (quality) => {
          if (quality) storeCarrier(quality.nodeId, quality);
        }),
      );
      register(
        subscribeEvent<LocalWifiReport>("cockpit://wifi-diag-updated", (report) => {
          received.add("wifiReport");
          receiveWifi(report);
        }),
      );
      register(
        subscribeEvent<WifiDiagProgress>("cockpit://wifi-diag-progress", (progress) => {
          setWifiProgress(progress);
        }),
      );
      register(
        subscribeEvent<IpCareNodeState | null>("cockpit://ip-care-updated", (next) => {
          if (next?.latest) storeIpCare(next.latest.nodeId, next);
        }),
      );
      register(
        subscribeEvent<IpCareStatusEvent>("cockpit://ip-care-status", (status) => {
          if (status.nodeId) setIpCareRunning(status.nodeId, status.running);
        }),
      );
    }

    void Promise.all(registrations).then(() => {
      if (lifecycle.signal.aborted) return;
      void hydrate(lifecycle.signal, received).finally(() => {
        if (!lifecycle.signal.aborted) setNodesLoading(false);
      });
    });

    return () => {
      lifecycle.abort();
      jobs.current.clear();
      for (const fn of unlisteners) fn();
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, [deleted, hydrate, lightweight, receiveWifi, setAuditRunning, setIpCareRunning, setWifiProgress, showToast, storeAudit, storeCarrier, storeIpCare]);

  const selectNode = useCallback(
    async (id: string) => {
      if (!isTauriRuntime()) {
        setActiveNodeId(id);
        return;
      }
      try {
        await api.setActiveNode(id);
      } catch {
        showToast("切换节点失败");
      }
    },
    [showToast],
  );

  const addNode = useCallback(
    async (payload: HandoffPayload) => {
      const created = await api.upsertNode(payload);
      deleted.delete(created.id);
      showToast(`已添加节点「${created.name}」`);
      return created;
    },
    [deleted, showToast],
  );

  const removeNode = useCallback(
    async (id: string) => {
      try {
        const seq = ++reorderSeqRef.current;
        const updated = await api.deleteNode(id);
        deleted.add(id);
        jobs.current.delete(`audit:${id}`);
        jobs.current.delete(`ipCare:${id}`);
        clearSnapshot(id);
        clearAudit(id);
        clearCarrier(id);
        clearIpCare(id);
        clearHistory(id);
        clearAuditRunning(id);
        clearIpCareRunning(id);
        clearAuditing(id);
        clearRunningIpCare(id);
        setLeakResult((previous) => (previous?.nodeId === id ? null : previous));
        if (seq === reorderSeqRef.current) setNodes(updated.filter((node) => !deleted.has(node.id)));
        else setNodes((current) => current.filter((node) => node.id !== id));
        showToast("已移除节点并清理本地凭据");
      } catch {
        showToast("移除节点失败");
      }
    },
    [
      clearAudit,
      clearAuditRunning,
      clearAuditing,
      clearCarrier,
      clearHistory,
      clearIpCare,
      clearIpCareRunning,
      clearRunningIpCare,
      clearSnapshot,
      deleted,
      showToast,
    ],
  );

  const mutateNodes = useCallback(
    async (optimistic: (prev: NodeConfig[]) => NodeConfig[], persist: () => Promise<NodeConfig[]>, errMsg: string, okMsg?: string) => {
      const seq = ++reorderSeqRef.current;
      setNodes(optimistic);
      if (!isTauriRuntime()) {
        if (okMsg) showToast(okMsg);
        return;
      }
      try {
        const saved = await persist();
        if (seq === reorderSeqRef.current) setNodes(saved.filter((node) => !deleted.has(node.id)));
        if (okMsg) showToast(okMsg);
      } catch {
        if (seq === reorderSeqRef.current) {
          const restored = await api.listNodes().catch(recover("nodes.restore-order", null));
          if (restored && seq === reorderSeqRef.current) setNodes(restored.filter((node) => !deleted.has(node.id)));
          showToast(errMsg);
        }
      }
    },
    [deleted, showToast],
  );

  const reorderNodes = useCallback(
    (orderedIds: string[]) =>
      mutateNodes(
        (prev) => reorderNodesByIds(prev, orderedIds),
        () => api.reorderNodes(orderedIds),
        "调整节点顺序失败",
      ),
    [mutateNodes],
  );

  const renameNode = useCallback(
    (id: string, name: string) =>
      mutateNodes(
        (prev) => renameNodeInList(prev, id, name),
        () => api.renameNode(id, name),
        "重命名节点失败",
        "节点名称已更新",
      ),
    [mutateNodes],
  );

  const loadHistory24h = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const buckets = await api.getHistory24h(activeNode.id);
      storeHistory(activeNode.id, buckets);
    } catch (err) {
      reportError("history.load-24h")(err);
    }
  }, [activeNode.id, storeHistory]);

  const runFullProbe = useCallback(async () => {
    if (!isTauriRuntime()) {
      showToast("当前为演示数据，未发起网络检测");
      return;
    }
    const job = startPendingJob(jobs.current, "full");
    if (!job) return;
    const generation = activeGeneration.current;
    const ai = aiRevision.current;
    const leakVersion = leakRevision.current;
    setIsProbing(true);
    try {
      const [probes, leak] = await Promise.allSettled([api.probeAiEndpoints(), api.runLeakCheck()]);
      if (!job.current()) return;
      if (probes.status === "fulfilled" && ai === aiRevision.current) {
        aiRevision.current++;
        setAiProbes(probes.value);
      }
      if (generation !== activeGeneration.current) return;
      if (leak.status === "fulfilled" && leakVersion === leakRevision.current && (!leak.value.nodeId || leak.value.nodeId === activeNodeIdRef.current)) {
        leakRevision.current++;
        setLeakResult(leak.value);
      }
      if (probes.status === "rejected" || leak.status === "rejected") throw new Error("Probe failed");
      await api.triggerRefresh();
      if (job.current() && generation === activeGeneration.current) showToast("已完成连通性和泄露检测");
    } catch {
      if (job.current() && generation === activeGeneration.current) showToast("检测未完成，请检查网络连接");
    } finally {
      if (job.finish()) setIsProbing(false);
    }
  }, [showToast]);

  const runCarrierProbe = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const job = startPendingJob(jobs.current, "carrier");
    if (!job) return;
    const generation = activeGeneration.current;
    setIsProbingCarriers(true);
    try {
      const result = await api.probeCarrierQuality();
      if (!job.current() || !result || generation !== activeGeneration.current || result.nodeId !== activeNodeIdRef.current) return;
      storeCarrier(result.nodeId, result);
      showToast(result?.error ? "三网探测遇到异常，请查看提示" : "三网回程延迟与丢包采样已更新");
    } catch {
      if (job.current() && generation === activeGeneration.current) showToast("三网探测调用失败");
    } finally {
      if (job.finish()) setIsProbingCarriers(false);
    }
  }, [showToast, storeCarrier]);

  const runAudit = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const id = activeNode.id;
    const job = startPendingJob(jobs.current, `audit:${id}`);
    if (!job) return;
    setIsAuditing(id, true);
    try {
      const report = await api.runSshAudit(id);
      if (!job.current() || deleted.has(id)) return;
      storeAudit(report.nodeId, report);
      if (report.nodeId !== activeNodeIdRef.current) return;
      showToast(report.error ? "SSH 体检未完成，请查看详情" : `VPS 内核深度体检得分 ${report.score}/100`);
    } catch {
      if (job.current() && id === activeNodeIdRef.current) showToast("SSH 体检调用失败");
    } finally {
      if (job.finish()) setIsAuditing(id, false);
    }
  }, [activeNode.id, deleted, showToast, setIsAuditing, storeAudit]);

  const runIpCare = useCallback(async () => {
    if (!isTauriRuntime()) {
      showToast("预览模式下已展示 IP 纯净度养护示例");
      return;
    }
    const id = activeNode.id;
    const job = startPendingJob(jobs.current, `ipCare:${id}`);
    if (!job) return;
    setIsRunningIpCare(id, true);
    try {
      const next = await api.runIpCare(id);
      if (!job.current() || deleted.has(id)) return;
      storeIpCare(next.latest?.nodeId ?? id, next);
      if ((next.latest?.nodeId ?? id) !== activeNodeIdRef.current) return;
      const rep = next.latest;
      if (!rep) {
        showToast("IP 纯净度体检未返回报告，请稍后重试");
      } else if (rep.error) {
        showToast(`IP 纯净度体检异常：${rep.error}`);
      } else if (rep.googleRadar.status === "cn_locked") {
        showToast(`IP 体检完成：${rep.score}/100（检测到 Google 地区判定为 CN，建议立即纠偏）`);
      } else if (rep.dnsblListed > 0) {
        showToast(`IP 体检完成：${rep.score}/100（命中 ${rep.dnsblListed} 项黑名单）`);
      } else {
        showToast(`IP 纯净度体检完成：${rep.score}/100`);
      }
    } catch (err) {
      if (job.current() && id === activeNodeIdRef.current) showToast(typeof err === "string" ? `IP 体检失败：${err}` : "IP 纯净度体检调用失败");
    } finally {
      if (job.finish()) setIsRunningIpCare(id, false);
    }
  }, [activeNode.id, deleted, showToast, setIsRunningIpCare, storeIpCare]);

  const saveIntelKeys = useCallback(
    async (patch: IpIntelKeysPatch) => {
      if (!isTauriRuntime()) {
        setIntelKeysStatus((prev) => ({
          abuseipdbConfigured:
            patch.abuseipdbKey !== undefined ? Boolean(patch.abuseipdbKey && patch.abuseipdbKey.trim().length > 0) : prev.abuseipdbConfigured,
          ipqsConfigured: patch.ipqsKey !== undefined ? Boolean(patch.ipqsKey && patch.ipqsKey.trim().length > 0) : prev.ipqsConfigured,
        }));
        showToast("预览模式：已更新 Key 配置状态，未写入文件");
        return true;
      }
      try {
        const updated = await api.saveIntelKeys(patch);
        setIntelKeysStatus(updated);
        const hasSet = Boolean(patch.abuseipdbKey?.trim() || patch.ipqsKey?.trim());
        showToast(hasSet ? "API Key 已保存至本地，文件仅当前用户可访问" : "已清除 API Key");
        return true;
      } catch (err) {
        showToast(typeof err === "string" ? err : "保存 API Key 失败");
        return false;
      }
    },
    [showToast],
  );

  const saveSettings = useCallback(
    async (patch: AppSettingsPatch) => {
      const quiet = Object.keys(patch).length === 1 && patch.glassTransparency !== undefined;
      if (!isTauriRuntime()) {
        setSettings((prev) => (prev ? { ...prev, ...patch } : prev));
        if (!quiet) showToast("偏好设置已更新");
        return;
      }
      try {
        await api.updateSettings(patch);
        if (!quiet) showToast("偏好设置已更新");
      } catch {
        showToast("保存偏好设置失败");
      }
    },
    [showToast],
  );

  const refreshNow = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const publish = snapshots.beginRead();
    const s = await api.triggerRefresh();
    if (s) publish(s.nodeId, s);
  }, [snapshots]);

  const theme: ThemeId = settings ? normalizeTheme(settings.theme) : readCachedTheme();
  const glassTransparency = settings ? normalizeGlassTransparency(settings.glassTransparency) : readCachedGlassTransparency();
  useEffect(() => {
    applyAppearance(theme, glassTransparency);
  }, [theme, glassTransparency]);

  return {
    hasPendingJobs,
    nodesLoading,
    nodes,
    activeNode,
    activeNodeId,
    isDemo,
    theme,
    platformInfo,
    snapshots: snapshots.proxy,
    snapshot,
    settings,
    aiProbes,
    leakResult: leakResult?.nodeId && leakResult.nodeId !== activeNode.id ? null : leakResult,
    auditReport: auditReport ?? null,
    carrierQuality: carrierQuality ?? null,
    wifiReport: wifi.report,
    prevWifiReport: wifi.prevReport,
    wifiProgress: wifi.progress,
    lastWifiFix: wifi.lastFix,
    ipCareState: ipCareState ?? null,
    intelKeysStatus,
    history24h: history24h ?? [],
    isProbing,
    isProbingCarriers,
    isAuditing: Boolean(isAuditing || auditRunning),
    isRunningIpCare: Boolean(isRunningIpCare || ipCareRunning),
    isRunningWifiDiag: wifi.isRunningDiag,
    isRunningWifiFix: wifi.isRunningFix,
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
    runWifiDiag: wifi.runDiag,
    runWifiSafeFix: wifi.runSafeFix,
    saveSettings,
    refreshNow,
  };
}
