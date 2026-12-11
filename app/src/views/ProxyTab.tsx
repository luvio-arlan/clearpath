import React, { lazy, Suspense, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronLeft, ChevronRight, FileCode2, Loader2, Plus, Sparkles } from "lucide-react";
import type { SubscriptionLive, SubscriptionProfile } from "../types/subscription";
import type { DeepLinkImport } from "../types/engine";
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

const ActivityPanel = lazy(() => import("../components/activity/ActivityPanel").then((m) => ({ default: m.ActivityPanel })));

export type ProxyView = "overview" | "subs" | "rules" | "activity" | "config" | "compose";

const VIEWS = [
  { id: "overview", label: "概览" },
  { id: "subs", label: "订阅" },
  { id: "rules", label: "规则" },
  { id: "activity", label: "连接" },
  { id: "config", label: "配置" },
] as const;

const PILL = "lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] font-medium text-zinc-200";

interface ProxyTabProps {
  view: ProxyView;
  onViewChange: (view: ProxyView) => void;
  toolbarSlot: HTMLElement | null;
  snapshot: TelemetrySnapshot | null;
  live: SubscriptionLive | null;
  isProbing: boolean;
  onProbe: () => void;
  onToast: (msg: string) => void;
  pendingImport?: DeepLinkImport | null;
  onPendingImportTaken?: () => void;
}

export const ProxyTab: React.FC<ProxyTabProps> = ({ view, onViewChange, toolbarSlot, snapshot, live, isProbing, onProbe, onToast, pendingImport, onPendingImportTaken }) => {
  const studio = useProfileStudio(onToast);
  const [importOpen, setImportOpen] = useState(false);
  const [prefill, setPrefill] = useState<DeepLinkImport | null>(null);
  useEffect(() => {
    if (!pendingImport) return;
    setPrefill(pendingImport);
    setImportOpen(true);
    onPendingImportTaken?.();
  }, [pendingImport, onPendingImportTaken]);
  const [aiOpen, setAiOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<SubscriptionProfile | null>(null);
  const editing = view === "rules" || view === "config";
  const mihomoConnected = Boolean(snapshot?.localShield.mihomoConnected);

  const openCompose = (profileId: string) => {
    studio.setComposeProfileId(profileId);
    onViewChange("compose");
    void studio.runCompose(profileId, studio.config, studio.profiles);
  };

  const toolbar = (
    <>
      {view === "compose" ? (
        <div className="flex items-center gap-2.5">
          <button type="button" onClick={() => onViewChange("config")} className={PILL}>
            <ChevronLeft className="h-3.5 w-3.5" />
            返回
          </button>
          <span className="text-[14px] font-semibold text-zinc-100">导出 Clash YAML</span>
        </div>
      ) : (
        <SegmentedControl label="代理视图" value={view} options={VIEWS} onChange={onViewChange} />
      )}

      <div className="ml-auto flex items-center gap-2">
        {view === "subs" && (
          <button type="button" onClick={() => setImportOpen(true)} className="lg-cta inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium">
            <Plus className="h-3.5 w-3.5" />
            导入订阅
          </button>
        )}
        {editing && (studio.savingConfig || studio.savedFlash || studio.dirty) && (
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
            ) : (
              <span className="text-amber-400">有未应用的修改</span>
            )}
          </span>
        )}
        {view !== "compose" && (
          <button type="button" onClick={() => setAiOpen(true)} className={PILL}>
            <Sparkles className="h-3.5 w-3.5 text-violet-400" />
            AI 接管
          </button>
        )}
      </div>
    </>
  );

  return (
    <div className={view === "overview" || view === "rules" || view === "activity" ? "flex h-full min-h-[520px] flex-col gap-3" : "flex flex-col gap-4"}>
      {toolbarSlot && createPortal(toolbar, toolbarSlot)}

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
          onOpenConfig={() => onViewChange("config")}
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

      {view === "activity" && (
        <Suspense fallback={null}>
          <ActivityPanel onToast={onToast} />
        </Suspense>
      )}

      {view === "config" && (
        <div className="mx-auto flex w-full max-w-[820px] flex-col gap-5 pb-4">
          <CustomConfigEditor
            config={studio.config}
            saving={studio.savingConfig}
            dirty={studio.dirty}
            onChange={studio.setConfig}
            onCommit={(next) => void studio.persistConfig(next)}
            onSave={() => studio.persistConfig(studio.config, { toast: true })}
            onResetDraft={() => studio.setConfig(studio.savedConfig)}
            onToast={onToast}
          />
          <RoutingEditor config={studio.config} profiles={studio.profiles} onCommit={(next) => void studio.persistConfig(next)} />
          <button
            type="button"
            onClick={() => openCompose(studio.composeProfileId)}
            disabled={studio.savingConfig}
            className="glass-card glass-card-hover flex h-[60px] w-full items-center gap-3 rounded-2xl px-4 text-left transition disabled:opacity-50"
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-fill text-zinc-300">
              <FileCode2 className="h-4 w-4" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[13.5px] font-semibold text-zinc-100">预览最终配置</span>
              <span className="truncate text-[12px] text-zinc-500">合成后的 Clash YAML，可复制或导出</span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500" />
          </button>
        </div>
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

      <ImportSubscriptionModal
        open={importOpen}
        prefill={prefill}
        onClose={() => {
          setImportOpen(false);
          setPrefill(null);
        }}
        onImport={studio.handleImport}
      />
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
