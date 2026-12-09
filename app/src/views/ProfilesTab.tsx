import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, SlidersHorizontal } from "lucide-react";
import type {
  ComposedConfigResult,
  CustomConfig,
  ImportSubscriptionRequest,
  SubscriptionProfile,
} from "../types/subscription";
import { api, isTauriRuntime } from "../lib/tauri";
import { copyText } from "../lib/clipboard";
import {
  buildPreviewComposedConfig,
  buildPreviewSubscriptions,
  DEFAULT_CUSTOM_CONFIG,
  filterProxyNodes,
  parseMultilineText,
} from "../lib/subscription";
import { useEngine } from "../hooks/useEngine";
import { useTransientFlag } from "../hooks/useTransientFlag";
import { SegmentedControl } from "../components/ui/Controls";
import { ConfirmModal } from "../components/AnimatedModal";
import { ImportSubscriptionModal } from "../components/profiles/ImportSubscriptionModal";
import { CustomConfigEditor } from "../components/profiles/CustomConfigEditor";
import { RoutingEditor } from "../components/profiles/RoutingEditor";
import { SubscriptionListPanel } from "../components/profiles/SubscriptionListPanel";
import { ComposePreviewPanel } from "../components/profiles/ComposePreviewPanel";

interface ProfilesTabProps {
  mihomoConnected: boolean;
  onToast: (msg: string) => void;
}

type SubView = "subs" | "routing" | "config" | "compose";

export const ProfilesTab: React.FC<ProfilesTabProps> = ({ mihomoConnected, onToast }) => {
  const [subView, setSubView] = useState<SubView>("subs");
  const [profiles, setProfiles] = useState<SubscriptionProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [config, setConfig] = useState<CustomConfig>(DEFAULT_CUSTOM_CONFIG);
  const [savedConfig, setSavedConfig] = useState<CustomConfig>(DEFAULT_CUSTOM_CONFIG);
  const [composed, setComposed] = useState<ComposedConfigResult | null>(null);
  const [composeProfileId, setComposeProfileId] = useState<string>("");

  const [loading, setLoading] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [composing, setComposing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [activatingId, setActivatingId] = useState<string | null>(null);
  const [importingNodes, setImportingNodes] = useState(false);
  const engine = useEngine();

  const [importModalOpen, setImportModalOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<SubscriptionProfile | null>(null);

  const [nodeQuery, setNodeQuery] = useState("");
  const [protoFilter, setProtoFilter] = useState("all");
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(new Set());
  const [copiedYaml, flashCopiedYaml] = useTransientFlag(2000);
  const [lastSavedPath, setLastSavedPath] = useState<string | null>(null);

  const dirty = useMemo(
    () => JSON.stringify(config) !== JSON.stringify(savedConfig),
    [config, savedConfig]
  );

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === selectedProfileId) ?? profiles[0] ?? null,
    [profiles, selectedProfileId]
  );

  const runCompose = useCallback(
    async (profileId: string, cfg: CustomConfig, currentProfiles: SubscriptionProfile[]) => {
      setComposing(true);
      try {
        if (!isTauriRuntime()) {
          const target = currentProfiles.find((p) => p.id === profileId) ?? null;
          setComposed(buildPreviewComposedConfig(cfg, target));
          return;
        }
        const cleanedCfg: CustomConfig = {
          ...cfg,
          customRules: parseMultilineText(cfg.customRules.join("\n")),
        };
        const res = await api.composeClashConfig(profileId || null, cleanedCfg);
        setComposed(res);
      } catch (err) {
        onToast(typeof err === "string" ? err : "合成 Clash 配置失败");
      } finally {
        setComposing(false);
      }
    },
    [onToast]
  );

  useEffect(() => {
    let alive = true;
    const load = async () => {
      setLoading(true);
      try {
        if (!isTauriRuntime()) {
          const previewSubs = buildPreviewSubscriptions();
          if (!alive) return;
          setProfiles(previewSubs);
          const firstId = previewSubs[0]?.id ?? "";
          setSelectedProfileId(firstId || null);
          setComposeProfileId(firstId);
          setComposed(buildPreviewComposedConfig(DEFAULT_CUSTOM_CONFIG, previewSubs[0] ?? null));
          return;
        }
        const [subs, cfg] = await Promise.all([api.listSubscriptions(), api.getCustomConfig()]);
        if (!alive) return;
        setProfiles(subs);
        setConfig(cfg);
        setSavedConfig(cfg);
        const firstId = subs[0]?.id ?? "";
        setSelectedProfileId(firstId || null);
        setComposeProfileId(firstId);
        const initial = await api.composeClashConfig(firstId || null, cfg).catch(() => null);
        if (alive && initial) setComposed(initial);
      } catch {
        if (alive) onToast("加载订阅与配置失败");
      } finally {
        if (alive) setLoading(false);
      }
    };
    void load();
    return () => {
      alive = false;
    };
  }, [onToast]);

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
      const next = [mock, ...profiles];
      setProfiles(next);
      setSelectedProfileId(id);
      setComposeProfileId(id);
      setSelectedIndices(new Set());
      onToast(`预览模式：已导入「${mock.name}」`);
      return;
    }
    const created = await api.importSubscription(req);
    const next = [created, ...profiles.filter((p) => p.id !== created.id)];
    setProfiles(next);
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
      onToast(typeof err === "string" ? err : "刷新订阅失败");
    } finally {
      setRefreshingId(null);
    }
  };

  const handleDelete = async (profile: SubscriptionProfile) => {
    if (!isTauriRuntime()) {
      const rest = profiles.filter((p) => p.id !== profile.id);
      setProfiles(rest);
      if (selectedProfileId === profile.id) setSelectedProfileId(rest[0]?.id ?? null);
      if (composeProfileId === profile.id) setComposeProfileId(rest[0]?.id ?? "");
      onToast(`已移除订阅「${profile.name}」`);
      return;
    }
    try {
      const rest = await api.deleteSubscription(profile.id);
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
      const fresh = await api.listSubscriptions();
      setProfiles(fresh);
      setSelectedIndices(new Set());
      onToast(
        `已接入观测列表：新增 ${res.imported} 个${res.updated > 0 ? `，更新 ${res.updated} 个` : ""}`
      );
    } catch (err) {
      onToast(typeof err === "string" ? err : "批量导入节点失败");
    } finally {
      setImportingNodes(false);
    }
  };

  const handleActivateProfile = async (profile: SubscriptionProfile) => {
    setActivatingId(profile.id);
    try {
      const ok = await engine.startProfile(profile.id);
      if (ok) {
        onToast(`已启用订阅「${profile.name}」并接管流量`);
      } else if (engine.error) {
        onToast(engine.error);
      }
    } finally {
      setActivatingId(null);
    }
  };

  const handleSaveConfig = async (goCompose: boolean) => {
    const cleaned: CustomConfig = {
      ...config,
      customRules: parseMultilineText(config.customRules.join("\n")),
    };
    setSavingConfig(true);
    try {
      const persisted = isTauriRuntime() ? await api.saveCustomConfig(cleaned) : cleaned;
      setConfig(persisted);
      setSavedConfig(persisted);
      const running = engine.status.phase === "running";
      onToast(
        isTauriRuntime()
          ? running
            ? "自定义配置已保存并热重载至运行中的内核"
            : "自定义配置已保存至本地 0600 私有目录"
          : "预览模式：自定义配置已更新"
      );
      if (goCompose) {
        setSubView("compose");
        await runCompose(composeProfileId, persisted, profiles);
      }
    } catch (err) {
      onToast(typeof err === "string" ? err : "保存自定义配置失败");
    } finally {
      setSavingConfig(false);
    }
  };

  const handleCopyYaml = async () => {
    if (!composed?.yaml) return;
    const ok = await copyText(composed.yaml);
    if (ok) {
      flashCopiedYaml();
      onToast("已复制完整 Clash / Mihomo YAML 配置");
    } else {
      onToast("复制失败，请先点击窗口后重试");
    }
  };

  const handleExport = async (applyToMihomo: boolean) => {
    if (!composed) return;
    if (!isTauriRuntime()) {
      const blob = new Blob([composed.yaml], { type: "text/yaml;charset=utf-8" });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = "clearpath-clash-config.yaml";
      a.click();
      URL.revokeObjectURL(blobUrl);
      onToast(
        applyToMihomo
          ? "预览模式：已下载配置文件（桌面端可直接热加载 Mihomo）"
          : "已下载 Clash 配置文件"
      );
      return;
    }
    setExporting(true);
    try {
      const cleaned: CustomConfig = {
        ...config,
        customRules: parseMultilineText(config.customRules.join("\n")),
      };
      const res = await api.exportClashConfig({
        profileId: composeProfileId || null,
        config: cleaned,
        applyToMihomo,
      });
      setLastSavedPath(res.savedPath);
      onToast(res.message);
    } catch (err) {
      onToast(typeof err === "string" ? err : "导出配置失败");
    } finally {
      setExporting(false);
    }
  };

  const availableProtos = useMemo(() => {
    if (!activeProfile) return [];
    return Array.from(new Set(activeProfile.nodes.map((n) => n.protocol.toLowerCase()))).sort();
  }, [activeProfile]);

  const filteredNodes = useMemo(
    () => (activeProfile ? filterProxyNodes(activeProfile.nodes, nodeQuery, protoFilter) : []),
    [activeProfile, nodeQuery, protoFilter]
  );

  const totalNodes = useMemo(() => profiles.reduce((acc, p) => acc + p.nodeCount, 0), [profiles]);

  const toggleNode = (index: number) => {
    setSelectedIndices((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIndices.size === filteredNodes.length && filteredNodes.length > 0) {
      setSelectedIndices(new Set());
    } else {
      setSelectedIndices(new Set(filteredNodes.map((n) => n.index)));
    }
  };

  return (
    <div className="space-y-4">
      <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-2xl px-5 py-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-emerald-400" />
            <span className="text-[14px] font-semibold text-zinc-100">订阅与自定义配置</span>
            <span className="shrink-0 whitespace-nowrap rounded-full border border-hairline bg-fill px-2.5 py-0.5 font-mono-num text-[11px] text-zinc-300">
              {profiles.length} 个订阅 · {totalNodes} 节点
            </span>
          </div>
          <p className="mt-1 text-[11.5px] text-zinc-400">
            自由导入 Clash / Mihomo、Sing-box、V2Ray / URI、Surge 订阅，支持可视化自定义覆写与一键合成导出
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <SegmentedControl
            label="功能视图"
            size="sm"
            value={subView}
            options={[
              { id: "subs", label: "订阅管理" },
              { id: "routing", label: "中转与直连" },
              { id: "config", label: "自定义配置" },
              { id: "compose", label: "合成导出" },
            ]}
            onChange={(next) => {
              setSubView(next);
              if (next === "compose") {
                void runCompose(composeProfileId, config, profiles);
              }
            }}
          />
          <button
            type="button"
            onClick={() => setImportModalOpen(true)}
            className="lg-cta inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium"
          >
            <Plus className="h-3.5 w-3.5" />
            导入订阅
          </button>
        </div>
      </div>

      {subView === "subs" && (
        <SubscriptionListPanel
          loading={loading}
          profiles={profiles}
          activeProfile={activeProfile}
          filteredNodes={filteredNodes}
          availableProtos={availableProtos}
          nodeQuery={nodeQuery}
          protoFilter={protoFilter}
          selectedIndices={selectedIndices}
          refreshingId={refreshingId}
          activatingId={activatingId}
          activeEngineProfileId={engine.status.profileId}
          engineRunning={engine.status.phase === "running"}
          importingNodes={importingNodes}
          onOpenImport={() => setImportModalOpen(true)}
          onOpenConfig={() => setSubView("config")}
          onSelectProfile={(id) => {
            setSelectedProfileId(id);
            setSelectedIndices(new Set());
            setProtoFilter("all");
          }}
          onActivateProfile={(p) => void handleActivateProfile(p)}
          onRefreshProfile={(p) => void handleRefresh(p)}
          onComposeProfile={(id) => {
            setComposeProfileId(id);
            setSubView("compose");
            void runCompose(id, config, profiles);
          }}
          onRequestDelete={setPendingDelete}
          onNodeQueryChange={setNodeQuery}
          onProtoFilterChange={setProtoFilter}
          onToggleNode={toggleNode}
          onToggleSelectAll={toggleSelectAll}
          onBatchImportNodes={() => void handleBatchImportNodes()}
        />
      )}

      {subView === "routing" && (
        <RoutingEditor
          config={config}
          profiles={profiles}
          saving={savingConfig}
          dirty={dirty}
          onChange={setConfig}
          onSave={() => handleSaveConfig(false)}
        />
      )}

      {subView === "config" && (
        <CustomConfigEditor
          config={config}
          saving={savingConfig}
          dirty={dirty}
          onChange={setConfig}
          onSave={() => handleSaveConfig(false)}
          onSaveAndCompose={() => handleSaveConfig(true)}
        />
      )}

      {subView === "compose" && (
        <ComposePreviewPanel
          profiles={profiles}
          composeProfileId={composeProfileId}
          composed={composed}
          composing={composing}
          exporting={exporting}
          copiedYaml={copiedYaml}
          mihomoConnected={mihomoConnected}
          lastSavedPath={lastSavedPath}
          onSelectProfile={(nextId) => {
            setComposeProfileId(nextId);
            void runCompose(nextId, config, profiles);
          }}
          onRecompose={() => void runCompose(composeProfileId, config, profiles)}
          onCopyYaml={() => void handleCopyYaml()}
          onExport={(apply) => void handleExport(apply)}
        />
      )}

      <ImportSubscriptionModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onImport={handleImport}
      />

      <ConfirmModal
        open={Boolean(pendingDelete)}
        title="移除订阅"
        message={
          pendingDelete
            ? `确定删除订阅「${pendingDelete.name}」及其本地缓存文件？（已接入观测列表的节点不受影响）`
            : ""
        }
        confirmLabel="移除订阅"
        danger
        onConfirm={() => {
          if (pendingDelete) {
            void handleDelete(pendingDelete);
          }
        }}
        onClose={() => setPendingDelete(null)}
      />
    </div>
  );
};
