import type React from "react";
import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronLeft, ChevronRight, FileCode2, Loader2, Plus } from "lucide-react";
import type { SubscriptionProfile } from "../types/subscription";
import type { DeepLinkImport } from "../types/engine";
import { type NodeSnapshots, useNodeSnapshot } from "../hooks/useNodeResults";
import { useProfileStudio } from "../hooks/useProfileStudio";
import { type NavKey, observesProxySnapshot, type ProxyView } from "../lib/workspace";
import { ConfirmModal } from "../components/AnimatedModal";
import { overviewPlaceholder } from "../components/profiles/FirstSubscription";

const LineOverviewTab = lazy(() => import("./LineOverviewTab").then((m) => ({ default: m.LineOverviewTab })));
const ImportSubscriptionModal = lazy(() => import("../components/profiles/ImportSubscriptionModal").then((m) => ({ default: m.ImportSubscriptionModal })));
const SubscriptionQuotaModal = lazy(() => import("../components/profiles/SubscriptionQuotaModal").then((m) => ({ default: m.SubscriptionQuotaModal })));
const CustomConfigEditor = lazy(() => import("../components/profiles/CustomConfigEditor").then((m) => ({ default: m.CustomConfigEditor })));
const RoutingEditor = lazy(() => import("../components/profiles/RoutingEditor").then((m) => ({ default: m.RoutingEditor })));
const RulesPanel = lazy(() => import("../components/profiles/RulesPanel").then((m) => ({ default: m.RulesPanel })));
const SubscriptionListPanel = lazy(() => import("../components/profiles/SubscriptionListPanel").then((m) => ({ default: m.SubscriptionListPanel })));
const ComposePreviewPanel = lazy(() => import("../components/profiles/ComposePreviewPanel").then((m) => ({ default: m.ComposePreviewPanel })));
const ActivityPanel = lazy(() => import("../components/activity/ActivityPanel").then((m) => ({ default: m.ActivityPanel })));

const PILL = "lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] font-medium text-zinc-200";

interface ProxyTabProps {
  view: ProxyView;
  onNavigate: (page: NavKey) => void;
  onDraftChange: (dirty: boolean) => void;
  toolbarSlot: HTMLElement | null;
  snapshots: NodeSnapshots;
  nodeId: string;
  isProbing: boolean;
  onProbe: () => void;
  onToast: (msg: string) => void;
  pendingImport?: DeepLinkImport | null;
  onPendingImportTaken?: () => void;
}

function useProxySnapshot(snapshots: NodeSnapshots, nodeId: string, view: ProxyView, studio: ReturnType<typeof useProfileStudio>, calibrating: boolean) {
  const { engine } = studio;
  const loading = !engine.ready && !engine.unavailable && studio.loading;
  const settled = loading ? "loading" : engine.ready && !engine.pending ? engine.status.phase : null;
  const observes = calibrating || observesProxySnapshot(view, studio.profiles.length, settled);
  const snapshot = useNodeSnapshot(snapshots, observes ? nodeId : null);
  return { snapshot, live: snapshot?.subscription ?? null };
}

function Overview({ engine, ...props }: React.ComponentProps<typeof LineOverviewTab> & { engine: ReturnType<typeof useProfileStudio>["engine"] }) {
  const placeholder = overviewPlaceholder(engine, props.loading, Boolean(props.profile), Boolean(props.snapshot?.localShield.mihomoConnected), props.onImport);
  return placeholder ?? <LineOverviewTab {...props} />;
}

export const ProxyTab: React.FC<ProxyTabProps> = ({
  view,
  onNavigate,
  onDraftChange,
  toolbarSlot,
  snapshots,
  nodeId,
  isProbing,
  onProbe,
  onToast,
  pendingImport,
  onPendingImportTaken,
}) => {
  const studio = useProfileStudio(onToast, view);
  useLayoutEffect(() => {
    onDraftChange(studio.dirty || studio.savingConfig);
    return () => onDraftChange(false);
  }, [onDraftChange, studio.dirty, studio.savingConfig]);
  const [importOpen, setImportOpen] = useState<boolean | null>(null);
  const [prefill, setPrefill] = useState<DeepLinkImport | null>(null);
  useEffect(() => {
    // 更换预填内容会重置整个表单，等用户完成或取消当前导入后再接收深链。
    if (!pendingImport || importOpen) return;
    setPrefill(pendingImport);
    setImportOpen(true);
    onPendingImportTaken?.();
  }, [pendingImport, importOpen, onPendingImportTaken]);
  const [backTo, setBackTo] = useState<"profiles" | "config">("config");
  const [pendingDelete, setPendingDelete] = useState<SubscriptionProfile | null>(null);
  const [quotaLoaded, setQuotaLoaded] = useState(false);
  const [calibrating, setCalibrating] = useState<SubscriptionProfile | null>(null);
  const editing = view === "rules" || view === "config";
  const { snapshot, live } = useProxySnapshot(snapshots, nodeId, view, studio, Boolean(calibrating));
  const mihomoConnected = Boolean(snapshot?.localShield.mihomoConnected);

  const openCompose = (profileId: string) => {
    studio.setComposeProfileId(profileId);
    setBackTo(view === "subs" ? "profiles" : "config");
    onNavigate("compose");
    void studio.runCompose(profileId, studio.config, studio.profiles);
  };

  if (studio.loadFailed) {
    return (
      <section role="alert" className="page-loading justify-items-center gap-4">
        暂时无法读取订阅与配置
        <button type="button" className="lg-glass-pill h-9 rounded-xl px-4" onClick={studio.retryLoad}>
          重试
        </button>
      </section>
    );
  }

  const toolbar = (
    <>
      {view === "compose" && (
        <div className="flex items-center gap-2.5">
          <button type="button" onClick={() => onNavigate(backTo)} className={PILL}>
            <ChevronLeft className="h-3.5 w-3.5" />
            返回
          </button>
        </div>
      )}

      <div className="ml-auto flex items-center gap-2">
        {view === "subs" && studio.profiles.length > 0 && (
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="lg-cta inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium"
          >
            <Plus className="h-3.5 w-3.5" />
            导入订阅
          </button>
        )}
        {editing && (studio.savingConfig || studio.savedFlash || studio.dirty) && (
          <span className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-fill px-2.5 text-[11.5px] text-zinc-400">
            {studio.savingConfig ? (
              <>
                <Loader2 className="h-3 w-3 animate-spin text-emerald-400" />
                正在保存
              </>
            ) : !studio.dirty && studio.savedFlash ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" />
                已保存
              </>
            ) : (
              <span className="text-amber-400">有未保存的修改</span>
            )}
          </span>
        )}
      </div>
    </>
  );

  return (
    <div
      className={
        view === "overview" || view === "rules" || view === "activity" || (view === "subs" && studio.profiles.length === 0)
          ? "proxy-view flex h-full min-h-[510px] flex-col gap-3"
          : "proxy-view flex flex-col gap-4"
      }
    >
      {toolbarSlot && createPortal(toolbar, toolbarSlot)}

      <Suspense
        fallback={
          <div role="status" className="page-loading">
            正在加载…
          </div>
        }
      >
        {view === "overview" && (
          <Overview
            engine={studio.engine}
            snapshot={snapshot}
            live={live}
            loading={studio.loading}
            profile={studio.profiles.find((p) => p.id === (studio.engine.status.profileId ?? live?.profileId)) ?? studio.profiles[0]}
            isProbing={isProbing}
            onProbe={onProbe}
            onImport={() => setImportOpen(true)}
            onProfiles={() => onNavigate("profiles")}
          />
        )}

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
            onSelectProfile={studio.selectProfile}
            onActivateProfile={(p) => void studio.handleActivateProfile(p)}
            onRefreshProfile={(p) => void studio.handleRefresh(p)}
            onCalibrateProfile={(profile) => {
              setQuotaLoaded(true);
              setCalibrating(profile);
            }}
            onComposeProfile={openCompose}
            onRequestDelete={setPendingDelete}
            onNodeQueryChange={studio.setNodeQuery}
            onProtoFilterChange={studio.setProtoFilter}
            onToggleNode={studio.toggleNode}
            onToggleSelectAll={studio.toggleSelectAll}
            onBatchImportNodes={() => void studio.handleBatchImportNodes()}
          />
        )}

        {editing && studio.loading && (
          <div role="status" className="page-loading">
            正在读取配置…
          </div>
        )}
        {view === "rules" && !studio.loading && <RulesPanel studio={studio} onToast={onToast} />}

        {view === "activity" && <ActivityPanel onToast={onToast} />}

        {view === "config" && !studio.loading && (
          <div className="mx-auto flex w-full max-w-[820px] flex-col gap-5 pb-4">
            <CustomConfigEditor
              config={studio.config}
              savedConfig={studio.savedConfig}
              saving={studio.savingConfig}
              dirty={studio.dirty}
              onChange={studio.setConfig}
              onCommit={(next) => void studio.persistConfig(next)}
              onSave={() => studio.persistConfig(studio.config, { toast: true, keepDraftOnError: true })}
              onResetDraft={() => studio.setConfig(studio.savedConfig)}
              onOpenShield={() => onNavigate("shield")}
              onToast={onToast}
            />
            <RoutingEditor config={studio.config} profiles={studio.profiles} onCommit={(next) => studio.persistConfig(next)} onToast={onToast} />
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
      </Suspense>
      {importOpen !== null && (
        <Suspense fallback={null}>
          <ImportSubscriptionModal
            open={importOpen}
            prefill={prefill}
            onClose={() => {
              setImportOpen(false);
              setPrefill(null);
            }}
            onImport={async (request) => {
              await studio.handleImport(request);
              onNavigate("profiles");
            }}
          />
        </Suspense>
      )}
      {quotaLoaded && (
        <Suspense fallback={null}>
          <SubscriptionQuotaModal profile={calibrating} onClose={() => setCalibrating(null)} onSave={studio.handleUpdateQuota} />
        </Suspense>
      )}
      <ConfirmModal
        open={Boolean(pendingDelete)}
        title="移除订阅"
        message={pendingDelete ? `删除「${pendingDelete.name}」和本地缓存？已添加到 VPS 列表的节点会保留。` : ""}
        confirmLabel="移除订阅"
        danger
        onConfirm={() => pendingDelete && void studio.handleDelete(pendingDelete)}
        onClose={() => setPendingDelete(null)}
      />
    </div>
  );
};
