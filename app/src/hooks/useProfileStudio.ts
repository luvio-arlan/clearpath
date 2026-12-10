import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ComposedConfigResult,
  CustomConfig,
  ImportSubscriptionRequest,
  SubscriptionProfile,
} from "../types/subscription";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { copyText } from "../lib/clipboard";
import {
  buildPreviewComposedConfig,
  buildPreviewSubscriptions,
  DEFAULT_CUSTOM_CONFIG,
  filterProxyNodes,
  parseMultilineText,
} from "../lib/subscription";
import { useEngine } from "./useEngine";
import { useTransientFlag } from "./useTransientFlag";

const errText = (err: unknown, fallback: string) => (typeof err === "string" ? err : fallback);
const cleanRules = (cfg: CustomConfig): CustomConfig => ({ ...cfg, customRules: parseMultilineText(cfg.customRules.join("\n")) });

export function useProfileStudio(onToast: (msg: string) => void) {
  const [profiles, setProfiles] = useState<SubscriptionProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [config, setConfig] = useState<CustomConfig>(DEFAULT_CUSTOM_CONFIG);
  const [savedConfig, setSavedConfig] = useState<CustomConfig>(DEFAULT_CUSTOM_CONFIG);
  const [composed, setComposed] = useState<ComposedConfigResult | null>(null);
  const [composeProfileId, setComposeProfileId] = useState("");
  const [loading, setLoading] = useState(true);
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
  const [copiedYaml, flashCopiedYaml] = useTransientFlag(2000);
  const [savedFlash, flashSaved] = useTransientFlag(1800);
  const saveSeqRef = useRef(0);
  const engine = useEngine();

  const dirty = useMemo(() => JSON.stringify(config) !== JSON.stringify(savedConfig), [config, savedConfig]);
  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === selectedProfileId) ?? profiles[0] ?? null,
    [profiles, selectedProfileId]
  );

  const runCompose = useCallback(
    async (profileId: string, cfg: CustomConfig, currentProfiles: SubscriptionProfile[]) => {
      setComposing(true);
      try {
        if (!isTauriRuntime()) {
          setComposed(buildPreviewComposedConfig(cfg, currentProfiles.find((p) => p.id === profileId) ?? null));
          return;
        }
        setComposed(await api.composeClashConfig(profileId || null, cleanRules(cfg)));
      } catch (err) {
        onToast(errText(err, "合成 Clash 配置失败"));
      } finally {
        setComposing(false);
      }
    },
    [onToast]
  );

  const reload = useCallback(
    async (alive: () => boolean = () => true) => {
      if (!isTauriRuntime()) {
        const previewSubs = buildPreviewSubscriptions();
        if (!alive()) return;
        setProfiles(previewSubs);
        const firstId = previewSubs[0]?.id ?? "";
        setSelectedProfileId((prev) => prev ?? (firstId || null));
        setComposeProfileId((prev) => prev || firstId);
        setComposed(buildPreviewComposedConfig(DEFAULT_CUSTOM_CONFIG, previewSubs[0] ?? null));
        return;
      }
      const [subs, cfg] = await Promise.all([api.listSubscriptions(), api.getCustomConfig()]);
      if (!alive()) return;
      setProfiles(subs);
      setConfig(cfg);
      setSavedConfig(cfg);
      const firstId = subs[0]?.id ?? "";
      setSelectedProfileId((prev) => (prev && subs.some((p) => p.id === prev) ? prev : firstId || null));
      setComposeProfileId((prev) => (prev && subs.some((p) => p.id === prev) ? prev : firstId));
    },
    []
  );

  useEffect(() => {
    let alive = true;
    setLoading(true);
    reload(() => alive)
      .catch(() => alive && onToast("加载订阅与配置失败"))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [onToast, reload]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    subscribeEvent<string>("cockpit://ai-bridge-changed", (tool) => {
      if (!active) return;
      void reload().catch(() => {});
      onToast(`AI 助手已执行「${tool}」，界面已同步`);
    })
      .then((fn) => (active ? (unlisten = fn) : fn()))
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, [onToast, reload]);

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
        nodes: buildPreviewSubscriptions()[0].nodes.slice(0, 2),
      };
      setProfiles((prev) => [mock, ...prev]);
      setSelectedProfileId(id);
      setComposeProfileId(id);
      setSelectedIndices(new Set());
      onToast(`预览模式：已导入「${mock.name}」`);
      return;
    }
    const created = await api.importSubscription(req);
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
      setProfiles((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      onToast(`已刷新「${updated.name}」（${updated.nodeCount} 个节点）`);
    } catch (err) {
      onToast(errText(err, "刷新订阅失败"));
    } finally {
      setRefreshingId(null);
    }
  };

  const handleDelete = async (profile: SubscriptionProfile) => {
    try {
      const rest = isTauriRuntime() ? await api.deleteSubscription(profile.id) : profiles.filter((p) => p.id !== profile.id);
      setProfiles(rest);
      if (selectedProfileId === profile.id) setSelectedProfileId(rest[0]?.id ?? null);
      if (composeProfileId === profile.id) setComposeProfileId(rest[0]?.id ?? "");
      setSelectedIndices(new Set());
      onToast(`已删除订阅「${profile.name}」`);
    } catch {
      onToast("删除订阅失败");
    }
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
      if (await engine.startProfile(profile.id)) onToast(`已启用订阅「${profile.name}」并接管流量`);
      else if (engine.error) onToast(engine.error);
    } finally {
      setActivatingId(null);
    }
  };

  const persistConfig = useCallback(
    async (nextCfg: CustomConfig, opts?: { goCompose?: boolean; toast?: boolean }) => {
      const cleaned = cleanRules(nextCfg);
      const seq = ++saveSeqRef.current;
      setConfig(nextCfg);
      setSavingConfig(true);
      try {
        const persisted = isTauriRuntime() ? await api.saveCustomConfig(cleaned) : cleaned;
        if (saveSeqRef.current === seq) {
          setConfig(persisted);
          setSavedConfig(persisted);
          flashSaved();
        }
        if (opts?.toast) {
          const running = engine.status.phase === "running";
          onToast(isTauriRuntime() ? (running ? "配置已保存并热重载至运行中的内核" : "配置已保存至本地私有目录") : "预览模式：配置已更新");
        }
        if (opts?.goCompose) await runCompose(composeProfileId, persisted, profiles);
        return true;
      } catch (err) {
        onToast(errText(err, "保存配置失败"));
        return false;
      } finally {
        if (saveSeqRef.current === seq) setSavingConfig(false);
      }
    },
    [composeProfileId, engine.status.phase, flashSaved, onToast, profiles, runCompose]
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
      const res = await api.exportClashConfig({ profileId: composeProfileId || null, config: cleanRules(config), applyToMihomo });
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
    [activeProfile]
  );
  const filteredNodes = useMemo(
    () => (activeProfile ? filterProxyNodes(activeProfile.nodes, nodeQuery, protoFilter) : []),
    [activeProfile, nodeQuery, protoFilter]
  );
  const totalNodes = useMemo(() => profiles.reduce((acc, p) => acc + p.nodeCount, 0), [profiles]);

  const toggleNode = (index: number) =>
    setSelectedIndices((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });

  const toggleSelectAll = () => {
    const unimported = filteredNodes.filter((n) => !n.alreadyInFleet);
    const allSelected = unimported.length > 0 && unimported.every((n) => selectedIndices.has(n.index));
    setSelectedIndices(allSelected ? new Set() : new Set(unimported.map((n) => n.index)));
  };

  const selectProfile = (id: string) => {
    setSelectedProfileId(id);
    setSelectedIndices(new Set());
    setProtoFilter("all");
  };

  return {
    engine,
    profiles,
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
