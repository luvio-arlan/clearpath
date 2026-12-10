import React, { useState } from "react";
import { Bot, Check, ChevronLeft, FileCode2, Loader2, Plus } from "lucide-react";
import type { SubscriptionLive, SubscriptionProfile } from "../types/subscription";
import type { TelemetrySnapshot } from "../types/telemetry";
import { useProfileStudio } from "../hooks/useProfileStudio";
import { SegmentedControl } from "../components/ui/Controls";
import { ConfirmModal } from "../components/AnimatedModal";
import { AiBridgeModal } from "../components/AiBridgePanel";
import { ImportSubscriptionModal } from "../components/profiles/ImportSubscriptionModal";
import { CustomConfigEditor } from "../components/profiles/CustomConfigEditor";
import { RoutingEditor } from "../components/profiles/RoutingEditor";
import { RulesPanel } from "../components/profiles/RulesPanel";
import { SubscriptionListPanel } from "../components/profiles/SubscriptionListPanel";
import { ComposePreviewPanel } from "../components/profiles/ComposePreviewPanel";
import { LineOverviewTab } from "./LineOverviewTab";

export type ProxyView = "overview" | "subs" | "rules" | "routing" | "kernel" | "compose";

const VIEWS = [
  { id: "overview", label: "概览", title: "连接状态、线路切换与出口检测" },
  { id: "subs", label: "订阅", title: "导入、更新与切换订阅" },
  { id: "rules", label: "规则", title: "自定义分流规则与内核生效规则" },
  { id: "routing", label: "中转与直连", title: "链式落地与直连白名单" },
  { id: "kernel", label: "内核", title: "使用场景、订阅分组与高级设置" },
] as const;

const PILL = "lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] font-medium text-zinc-200";

interface ProxyTabProps {
  view: ProxyView;
  onViewChange: (view: ProxyView) => void;
  snapshot: TelemetrySnapshot | null;
  live: SubscriptionLive | null;
  isProbing: boolean;
  onProbe: () => void;
  onToast: (msg: string) => void;
}

export const ProxyTab: React.FC<ProxyTabProps> = ({ view, onViewChange, snapshot, live, isProbing, onProbe, onToast }) => {
  const studio = useProfileStudio(onToast);
  const [importOpen, setImportOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<SubscriptionProfile | null>(null);
  const editing = view === "rules" || view === "routing" || view === "kernel";
  const mihomoConnected = Boolean(snapshot?.localShield.mihomoConnected);

  const openCompose = (profileId: string) => {
    studio.setComposeProfileId(profileId);
    onViewChange("compose");
    void studio.runCompose(profileId, studio.config, studio.profiles);
  };

  return (
    <div className={view === "overview" ? "flex h-full min-h-[600px] flex-col gap-3" : "flex flex-col gap-4"}>
      <div className="flex h-8 shrink-0 items-center justify-between gap-3">
        {view === "compose" ? (
          <div className="flex items-center gap-2.5">
            <button type="button" onClick={() => onViewChange("kernel")} className={PILL}>
              <ChevronLeft className="h-3.5 w-3.5" />
              返回
            </button>
            <span className="text-[14px] font-semibold text-zinc-100">导出 Clash YAML</span>
          </div>
        ) : (
          <SegmentedControl label="代理视图" value={view} options={VIEWS} onChange={onViewChange} />
        )}

        <div className="flex items-center gap-2">
          {view === "subs" && (
            <>
              {studio.profiles.length > 0 && (
                <span className="hidden shrink-0 whitespace-nowrap font-mono-num text-[11.5px] text-zinc-500 xl:inline">
                  {studio.profiles.length} 个订阅 · {studio.totalNodes} 条线路
                </span>
              )}
              <button type="button" onClick={() => setImportOpen(true)} className="lg-cta inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium">
                <Plus className="h-3.5 w-3.5" />
                导入订阅
              </button>
            </>
          )}
          {editing && (
            <span className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-fill px-2.5 text-[11.5px] text-zinc-400">
              {studio.savingConfig ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin text-emerald-400" />
                  热重载中
                </>
              ) : studio.savedFlash ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" />
                  已生效
                </>
              ) : studio.dirty ? (
                <span className="text-amber-400">有未应用的修改</span>
              ) : (
                "修改即时生效"
              )}
            </span>
          )}
          {view === "kernel" && (
            <button type="button" onClick={() => openCompose(studio.composeProfileId)} disabled={studio.savingConfig} className={`${PILL} disabled:opacity-50`}>
              <FileCode2 className="h-3.5 w-3.5" />
              预览 YAML
            </button>
          )}
          {view !== "compose" && (
            <button type="button" onClick={() => setAiOpen(true)} title="让 Claude Code、Codex 等 AI 助手帮你调整代理" className={PILL}>
              <Bot className="h-3.5 w-3.5 text-violet-300" />
              AI 接管
            </button>
          )}
        </div>
      </div>

      {view === "overview" && snapshot && <LineOverviewTab snapshot={snapshot} live={live} isProbing={isProbing} onProbe={onProbe} />}

      {view === "subs" && (
        <SubscriptionListPanel
          loading={studio.loading}
          profiles={studio.profiles}
          activeProfile={studio.activeProfile}
          filteredNodes={studio.filteredNodes}
          availableProtos={studio.availableProtos}
          nodeQuery={studio.nodeQuery}
          protoFilter={studio.protoFilter}
          selectedIndices={studio.selectedIndices}
          refreshingId={studio.refreshingId}
          activatingId={studio.activatingId}
          activeEngineProfileId={studio.engine.status.profileId}
          engineRunning={studio.engine.status.phase === "running"}
          importingNodes={studio.importingNodes}
          onOpenImport={() => setImportOpen(true)}
          onOpenConfig={() => onViewChange("kernel")}
          onSelectProfile={studio.selectProfile}
          onActivateProfile={(p) => void studio.handleActivateProfile(p)}
          onRefreshProfile={(p) => void studio.handleRefresh(p)}
          onComposeProfile={openCompose}
          onRequestDelete={setPendingDelete}
          onNodeQueryChange={studio.setNodeQuery}
          onProtoFilterChange={studio.setProtoFilter}
          onToggleNode={studio.toggleNode}
          onToggleSelectAll={studio.toggleSelectAll}
          onBatchImportNodes={() => void studio.handleBatchImportNodes()}
        />
      )}

      {view === "rules" && <RulesPanel studio={studio} onToast={onToast} />}

      {view === "routing" && <RoutingEditor config={studio.config} profiles={studio.profiles} onCommit={(next) => void studio.persistConfig(next)} />}

      {view === "kernel" && (
        <CustomConfigEditor
          config={studio.config}
          saving={studio.savingConfig}
          dirty={studio.dirty}
          onChange={studio.setConfig}
          onCommit={(next) => void studio.persistConfig(next)}
          onSave={() => studio.persistConfig(studio.config, { toast: true })}
          onResetDraft={() => studio.setConfig(studio.savedConfig)}
        />
      )}

      {view === "compose" && (
        <ComposePreviewPanel
          profiles={studio.profiles}
          composeProfileId={studio.composeProfileId}
          composed={studio.composed}
          composing={studio.composing}
          exporting={studio.exporting}
          copiedYaml={studio.copiedYaml}
          mihomoConnected={mihomoConnected}
          lastSavedPath={studio.lastSavedPath}
          onSelectProfile={(nextId) => {
            studio.setComposeProfileId(nextId);
            void studio.runCompose(nextId, studio.config, studio.profiles);
          }}
          onRecompose={() => void studio.runCompose(studio.composeProfileId, studio.config, studio.profiles)}
          onCopyYaml={() => void studio.handleCopyYaml()}
          onExport={(apply) => void studio.handleExport(apply)}
        />
      )}

      <ImportSubscriptionModal open={importOpen} onClose={() => setImportOpen(false)} onImport={studio.handleImport} />
      <AiBridgeModal open={aiOpen} onClose={() => setAiOpen(false)} onToast={onToast} />
      <ConfirmModal
        open={Boolean(pendingDelete)}
        title="移除订阅"
        message={pendingDelete ? `确定删除订阅「${pendingDelete.name}」及其本地缓存文件？（已接入观测列表的节点不受影响）` : ""}
        confirmLabel="移除订阅"
        danger
        onConfirm={() => pendingDelete && void studio.handleDelete(pendingDelete)}
        onClose={() => setPendingDelete(null)}
      />
    </div>
  );
};
