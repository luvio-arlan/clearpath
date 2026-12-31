import { configLimitError } from "../lib/configLimits";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComposedConfigResult, CustomConfig, ImportSubscriptionRequest, SubscriptionProfile, UpdateSubscriptionQuotaRequest } from "../types/subscription";
import { api, browserPreview, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import type { ProxyView } from "../lib/workspace";
import { requestGate } from "../lib/requestGate";
import { copyText } from "../lib/clipboard";
import {
  applyQuotaOverridePreview,
  buildPreviewComposedConfig,
  DEFAULT_CUSTOM_CONFIG,
  configSaveQueue,
  rebaseConfigDraft,
  filterProxyNodes,
  isQuotaOverrideEmpty,
  parseMultilineText,
  resolveQuotaOverride,
  toggleVisibleNodes,
} from "../lib/subscription";
import { useEngine } from "./useEngine";
import { useTransientFlag } from "./useTransientFlag";
import { reportError } from "../lib/report";

const errText = (err: unknown, fallback: string) => (typeof err === "string" ? err : fallback);
const cleanRules = (cfg: CustomConfig): CustomConfig => ({ ...cfg, customRules: parseMultilineText(cfg.customRules.join("\n")) });

export function useProfileStudio(onToast: (msg: string) => void, view: ProxyView) {
  const [profiles, setProfiles] = useState<SubscriptionProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [config, setConfig] = useState<CustomConfig>(DEFAULT_CUSTOM_CONFIG);
  const [savedConfig, setSavedConfig] = useState<CustomConfig>(DEFAULT_CUSTOM_CONFIG);
  const savedConfigRef = useRef<CustomConfig>(DEFAULT_CUSTOM_CONFIG);
  savedConfigRef.current = savedConfig;
  const [composed, setComposed] = useState<ComposedConfigResult | null>(null);
  const [composeProfileId, setComposeProfileId] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [composing, setComposing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [activatingId, setActivatingId] = useState<string | null>(null);
  const [importingNodes, setImportingNodes] = useState(false);
  const [nodeQuery, setNodeQuery] = useState("");
  const [protoFilter, setProtoFilter] = useState("all");
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(new Set());
  const [lastSavedPath, setLastSavedPath] = useState<string | null>(null);
  const [copiedYaml, flashCopiedYaml] = useTransientFlag(2000, composeProfileId);
  const [savedFlash, flashSaved, clearSaved] = useTransientFlag(1800);
  const saveSeqRef = useRef(0);
  const [saveConfig] = useState(() => configSaveQueue(async (draft, base) => (isTauriRuntime() ? api.saveCustomConfig(draft, base) : draft)));
  const composeGate = useRef(requestGate());
  const engine = useEngine();
  const reads = useRef(requestGate());
  const [started, setStarted] = useState(false);
  const needsData = view === "overview" ? engine.unavailable || (engine.ready && engine.status.phase !== "running") : view !== "activity";
  useEffect(() => {
    if (needsData) setStarted(true);
  }, [needsData]);

  const dirty = useMemo(() => JSON.stringify(config) !== JSON.stringify(savedConfig), [config, savedConfig]);
  const editing = useRef(false);
  editing.current = dirty || savingConfig;
  const runningId = engine.status.phase === "running" ? engine.status.profileId : null;
  const activeProfile = profiles.find((p) => p.id === selectedProfileId) ?? profiles.find((p) => p.id === runningId) ?? profiles[0] ?? null;

  // 用量轮询只会更新元数据。原文被替换时，旧的节点下标不能复用。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 按订阅版本重置勾选
  useEffect(() => setSelectedIndices(new Set()), [activeProfile?.id, activeProfile?.updatedAt]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 切换订阅时清空筛选
  useEffect(() => {
    setNodeQuery("");
    setProtoFilter("all");
  }, [activeProfile?.id]);

  const runCompose = useCallback(
    async (profileId: string, cfg: CustomConfig, currentProfiles: SubscriptionProfile[]) => {
      const request = composeGate.current.start(true);
      if (!request) return;
      setComposing(true);
      setComposed(null);
      setLastSavedPath(null);
      try {
        const cleaned = cleanRules(cfg);
        const error = configLimitError(cleaned);
        if (error) return onToast(error);
        const next = isTauriRuntime()
          ? await api.composeClashConfig(profileId || null, cleaned)
          : buildPreviewComposedConfig(cleaned, currentProfiles.find((p) => p.id === profileId) ?? null);
        if (request.current()) setComposed(next);
      } catch (err) {
        if (request.current()) onToast(errText(err, "合成 Clash 配置失败"));
      } finally {
        if (request.current()) setComposing(false);
        request.finish();
      }
    },
    [onToast],
  );

  const reload = useCallback(
    async (includeConfig: boolean) => {
      const read = reads.current.start(true);
      if (!read) return;
      const revision = saveSeqRef.current;
      try {
        const [subs, cfg] = isTauriRuntime()
          ? await Promise.all([api.listSubscriptions(), includeConfig ? api.getCustomConfig() : null])
          : ([new URLSearchParams(window.location.search).get("sub") === "empty" ? [] : (await browserPreview()).buildPreviewSubscriptions(), null] as const);
        if (!read.current()) return;
        setLoadFailed(false);
        setProfiles(subs);
        if (cfg && !editing.current && revision === saveSeqRef.current) {
          setConfig(cfg);
          setSavedConfig(cfg);
        }
        const firstId = subs[0]?.id ?? "";
        setSelectedProfileId((prev) => (prev && subs.some((p) => p.id === prev) ? prev : null));
        setComposeProfileId((prev) => (prev && subs.some((p) => p.id === prev) ? prev : firstId));
      } catch (err) {
        if (read.current()) {
          setLoadFailed(true);
          onToast(errText(err, "加载订阅与配置失败"));
        }
      } finally {
        if (read.current()) setLoading(false);
        read.finish();
      }
    },
    [onToast],
  );

  useEffect(() => {
    if (!started) return;
    let active = true;
    const gate = reads.current;
    const cleanup: Array<() => void> = [];
    const keep = (fn: () => void) => {
      if (active) cleanup.push(fn);
      else fn();
    };
    void reload(true);
    subscribeEvent<string>("cockpit://ai-bridge-changed", () => {
      if (active) void reload(true);
    })
      .then(keep)
      .catch(reportError("profiles.load"));
    subscribeEvent<null>("cockpit://subscriptions-changed", () => {
      if (active) void reload(true);
    })
      .then(keep)
      .catch(reportError("profiles.load"));
    return () => {
      active = false;
      gate.invalidate();
      for (const fn of cleanup) fn();
    };
  }, [reload, started]);

  const handleImport = async (req: ImportSubscriptionRequest) => {
    if (!isTauriRuntime()) {
      const id = `preview-${Date.now()}`;
      const mock: SubscriptionProfile = {
        id,
        name: req.name || (req.url ? "自定义链接订阅" : "本地自定义配置"),
        sourceType: req.url ? "url" : "manual",
        hasUrl: Boolean(req.url),
        urlPreview: req.url ? "https://custom.sub/•••" : null,
        format: "clash",
        nodeCount: 2,
        ruleCount: 10,
        groupCount: 2,
        updatedAt: new Date().toISOString(),
        nodes: (await browserPreview()).buildPreviewSubscriptions()[0]?.nodes.slice(0, 2) ?? [],
      };
      setProfiles((prev) => [mock, ...prev]);
      setSelectedProfileId(id);
      setComposeProfileId(id);
      setSelectedIndices(new Set());
      onToast(`预览模式：已导入「${mock.name}」`);
      return;
    }
    const created = await api.importSubscription(req);
    reads.current.invalidate();
    setLoading(false);
    setProfiles((prev) => [created, ...prev.filter((p) => p.id !== created.id)]);
    setSelectedProfileId(created.id);
    setComposeProfileId(created.id);
    setSelectedIndices(new Set());
    onToast(`已导入「${created.name}」（解析 ${created.nodeCount} 个节点）`);
  };

  const handleRefresh = async (profile: SubscriptionProfile) => {
    if (!isTauriRuntime()) {
      onToast(`预览模式：已刷新「${profile.name}」`);
      return;
    }
    setRefreshingId(profile.id);
    try {
      const updated = await api.refreshSubscription(profile.id);
      reads.current.invalidate();
      setProfiles((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      onToast(updated.lastError || `已更新「${updated.name}」 · ${updated.nodeCount} 条线路`);
    } catch (err) {
      onToast(errText(err, "刷新订阅失败"));
      void reload(false);
    } finally {
      setRefreshingId(null);
    }
  };

  const handleDelete = async (profile: SubscriptionProfile) => {
    try {
      const rest = isTauriRuntime() ? await api.deleteSubscription(profile.id) : profiles.filter((p) => p.id !== profile.id);
      reads.current.invalidate();
      setProfiles(rest);
      if (selectedProfileId === profile.id) setSelectedProfileId(null);
      if (composeProfileId === profile.id) setComposeProfileId(rest[0]?.id ?? "");
      setSelectedIndices(new Set());
      onToast(`已删除订阅「${profile.name}」`);
    } catch (err) {
      onToast(errText(err, "删除订阅失败"));
    }
  };

  const handleUpdateQuota = async (req: UpdateSubscriptionQuotaRequest) => {
    if (!isTauriRuntime()) {
      setProfiles((prev) =>
        prev.map((p) => {
          if (p.id !== req.profileId) return p;
          const raw = p.rawUserInfo ?? (!p.quotaOverride ? p.userInfo : null) ?? null;
          const nextOv = resolveQuotaOverride(p.quotaOverride, raw, req);
          return {
            ...p,
            rawUserInfo: raw,
            quotaOverride: nextOv,
            userInfo: applyQuotaOverridePreview(raw, nextOv),
          };
        }),
      );
      onToast("预览模式：已更新流量与到期校准");
      return;
    }
    const updated = await api.updateSubscriptionQuota(req);
    reads.current.invalidate();
    setProfiles((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    onToast(isQuotaOverrideEmpty(updated.quotaOverride) ? `已恢复「${updated.name}」默认流量统计` : `已更新「${updated.name}」流量与到期校准`);
  };

  const handleBatchImportNodes = async () => {
    if (!activeProfile || selectedIndices.size === 0) return;
    if (!isTauriRuntime()) {
      onToast(`预览模式：已将 ${selectedIndices.size} 个节点加入观测列表`);
      setSelectedIndices(new Set());
      return;
    }
    setImportingNodes(true);
    try {
      const res = await api.importSubscriptionNodes({
        profileId: activeProfile.id,
        updatedAt: activeProfile.updatedAt,
        nodeIndices: Array.from(selectedIndices).sort((a, b) => a - b),
      });
      setProfiles(await api.listSubscriptions());
      setSelectedIndices(new Set());
      onToast(`已接入观测列表：新增 ${res.imported} 个${res.updated > 0 ? `，更新 ${res.updated} 个` : ""}`);
    } catch (err) {
      onToast(errText(err, "批量导入节点失败"));
    } finally {
      setImportingNodes(false);
    }
  };

  const handleActivateProfile = async (profile: SubscriptionProfile) => {
    setActivatingId(profile.id);
    try {
      if (await engine.startProfile(profile.id)) {
        setSelectedProfileId(null);
        onToast(`已启用订阅「${profile.name}」`);
      } else onToast(engine.error || engine.status.lastError || "未能启用订阅，请检查网络服务和配置");
    } finally {
      setActivatingId(null);
    }
  };

  const persistConfig = useCallback(
    async (nextCfg: CustomConfig, opts?: { goCompose?: boolean; toast?: boolean; keepDraftOnError?: boolean }) => {
      clearSaved();
      const cleaned = cleanRules(nextCfg);
      const error = configLimitError(cleaned);
      if (error) {
        onToast(error);
        return false;
      }
      const seq = ++saveSeqRef.current;
      setConfig(nextCfg);
      setSavingConfig(true);
      try {
        const persisted = await saveConfig(cleaned, savedConfigRef.current);
        savedConfigRef.current = persisted;
        setSavedConfig(persisted);
        if (saveSeqRef.current !== seq) return false;
        setConfig((current) => (current === nextCfg ? persisted : rebaseConfigDraft(nextCfg, current, persisted)));
        flashSaved();
        if (opts?.toast) {
          onToast(isTauriRuntime() ? "已保存配置" : "已更新演示配置");
        }
        if (opts?.goCompose) await runCompose(composeProfileId, persisted, profiles);
        return true;
      } catch (err) {
        if (saveSeqRef.current !== seq) return false;
        if (!opts?.keepDraftOnError) {
          // Revert the optimistic fields only. Text entered since the click stays editable.
          const confirmed = savedConfigRef.current;
          setConfig((current) => (current === nextCfg ? confirmed : rebaseConfigDraft(nextCfg, current, confirmed)));
        }
        onToast(errText(err, "保存配置失败"));
        return false;
      } finally {
        if (saveSeqRef.current === seq) setSavingConfig(false);
      }
    },
    [clearSaved, composeProfileId, flashSaved, onToast, profiles, runCompose, saveConfig],
  );

  const handleCopyYaml = async () => {
    if (!composed?.yaml) return;
    if (await copyText(composed.yaml)) {
      flashCopiedYaml();
      onToast("已复制完整 Clash / Mihomo YAML 配置");
    } else {
      onToast("复制失败，请先点击窗口后重试");
    }
  };

  const handleExport = async (applyToMihomo: boolean) => {
    if (!composed) return;
    const cleaned = cleanRules(config);
    const error = configLimitError(cleaned);
    if (error) return onToast(error);
    if (!isTauriRuntime()) {
      const blobUrl = URL.createObjectURL(new Blob([composed.yaml], { type: "text/yaml;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = "clearpath-clash-config.yaml";
      a.click();
      URL.revokeObjectURL(blobUrl);
      onToast(applyToMihomo ? "预览模式：已下载配置文件（桌面端可直接热加载 Mihomo）" : "已下载 Clash 配置文件");
      return;
    }
    setExporting(true);
    try {
      const res = await api.exportClashConfig({ profileId: composeProfileId || null, config: cleaned, applyToMihomo });
      setLastSavedPath(res.savedPath);
      onToast(res.message);
    } catch (err) {
      onToast(errText(err, "导出配置失败"));
    } finally {
      setExporting(false);
    }
  };

  const availableProtos = useMemo(
    () => (activeProfile ? Array.from(new Set(activeProfile.nodes.map((n) => n.protocol.toLowerCase()))).sort() : []),
    [activeProfile],
  );
  const filteredNodes = useMemo(
    () => (activeProfile ? filterProxyNodes(activeProfile.nodes, nodeQuery, protoFilter) : []),
    [activeProfile, nodeQuery, protoFilter],
  );
  const totalNodes = useMemo(() => profiles.reduce((acc, p) => acc + p.nodeCount, 0), [profiles]);

  const toggleNode = (index: number) =>
    setSelectedIndices((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });

  const toggleSelectAll = () => setSelectedIndices((prev) => toggleVisibleNodes(prev, filteredNodes));

  const selectProfile = (id: string) => {
    setSelectedProfileId(id);
    setSelectedIndices(new Set());
    setProtoFilter("all");
  };

  return {
    engine,
    profiles,
    loadFailed: loadFailed && needsData,
    retryLoad: () => void reload(true),
    activeProfile,
    config,
    setConfig,
    savedConfig,
    dirty,
    composed,
    composeProfileId,
    setComposeProfileId,
    loading,
    savingConfig,
    savedFlash,
    composing,
    exporting,
    refreshingId,
    activatingId,
    importingNodes,
    nodeQuery,
    setNodeQuery,
    protoFilter,
    setProtoFilter,
    selectedIndices,
    copiedYaml,
    lastSavedPath,
    availableProtos,
    filteredNodes,
    totalNodes,
    runCompose,
    persistConfig,
    handleImport,
    handleRefresh,
    handleUpdateQuota,
    handleDelete,
    handleBatchImportNodes,
    handleActivateProfile,
    handleCopyYaml,
    handleExport,
    toggleNode,
    toggleSelectAll,
    selectProfile,
  };
}

export type ProfileStudio = ReturnType<typeof useProfileStudio>;
