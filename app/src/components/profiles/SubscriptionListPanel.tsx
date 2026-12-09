import React from "react";
import {
  Check,
  FileCode2,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import type { ParsedProxyPreview, SubscriptionProfile } from "../../types/subscription";
import { formatBytes, formatCheckedAt } from "../../lib/format";
import { stripFlag } from "../../lib/lines";
import { formatAutoRefresh, formatSubscriptionFormat, summarizeUserInfo } from "../../lib/subscription";
import { SegmentedControl } from "../ui/Controls";

interface SubscriptionListPanelProps {
  loading: boolean;
  profiles: SubscriptionProfile[];
  activeProfile: SubscriptionProfile | null;
  filteredNodes: ParsedProxyPreview[];
  availableProtos: string[];
  nodeQuery: string;
  protoFilter: string;
  selectedIndices: Set<number>;
  refreshingId: string | null;
  activatingId: string | null;
  activeEngineProfileId: string | null;
  engineRunning: boolean;
  importingNodes: boolean;
  onOpenImport: () => void;
  onOpenConfig: () => void;
  onSelectProfile: (profileId: string) => void;
  onActivateProfile: (profile: SubscriptionProfile) => void;
  onRefreshProfile: (profile: SubscriptionProfile) => void;
  onComposeProfile: (profileId: string) => void;
  onRequestDelete: (profile: SubscriptionProfile) => void;
  onNodeQueryChange: (q: string) => void;
  onProtoFilterChange: (proto: string) => void;
  onToggleNode: (index: number) => void;
  onToggleSelectAll: () => void;
  onBatchImportNodes: () => void;
}

export const SubscriptionListPanel: React.FC<SubscriptionListPanelProps> = ({
  loading,
  profiles,
  activeProfile,
  filteredNodes,
  availableProtos,
  nodeQuery,
  protoFilter,
  selectedIndices,
  refreshingId,
  activatingId,
  activeEngineProfileId,
  engineRunning,
  importingNodes,
  onOpenImport,
  onOpenConfig,
  onSelectProfile,
  onActivateProfile,
  onRefreshProfile,
  onComposeProfile,
  onRequestDelete,
  onNodeQueryChange,
  onProtoFilterChange,
  onToggleNode,
  onToggleSelectAll,
  onBatchImportNodes,
}) => {
  if (loading) {
    return (
      <div className="glass-card flex items-center justify-center gap-2 rounded-2xl py-12 text-[12.5px] text-zinc-400">
        <RefreshCw className="h-4 w-4 animate-spin text-emerald-400" />
        正在加载订阅…
      </div>
    );
  }

  if (profiles.length === 0) {
    return (
      <div className="glass-card flex flex-col items-center justify-center rounded-2xl px-6 py-14 text-center">
        <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-500/12 text-emerald-400">
          <Layers className="h-5 w-5" />
        </span>
        <h3 className="mt-3.5 text-[15px] font-semibold text-zinc-100">导入你的第一个订阅</h3>
        <p className="mt-1 max-w-sm text-[12px] leading-relaxed text-zinc-400">
          支持 Clash、Sing-box、Surge 与 V2Ray 链接或本地文件，全部仅存于本机。
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={onOpenImport}
            className="lg-cta inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-medium"
          >
            <Plus className="h-4 w-4" />
            导入订阅
          </button>
          <button
            type="button"
            onClick={onOpenConfig}
            className="lg-glass-pill inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-medium text-zinc-200"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            高级配置
          </button>
        </div>
      </div>
    );
  }

  const unimportedNodes = filteredNodes.filter((n) => !n.alreadyInFleet);
  const allUnimportedSelected =
    unimportedNodes.length > 0 && unimportedNodes.every((n) => selectedIndices.has(n.index));
  const showSearch = (activeProfile?.nodes.length ?? 0) > 6 || Boolean(nodeQuery.trim());
  const showProtoFilter = availableProtos.length > 1;
  const gridCols = profiles.length === 1 ? "grid-cols-1" : "grid-cols-1 md:grid-cols-2";

  return (
    <div className="space-y-3.5">
      <div className={`grid gap-3 ${gridCols}`}>
        {profiles.map((profile) => {
          const selected = activeProfile?.id === profile.id;
          const isActiveInEngine = activeEngineProfileId === profile.id && engineRunning;
          const isActivating = activatingId === profile.id;
          const info = summarizeUserInfo(profile.userInfo);
          const updated = formatCheckedAt(profile.updatedAt);
          const metaParts = [
            formatSubscriptionFormat(profile.format),
            `${profile.nodeCount} 条线路`,
            profile.ruleCount > 0 ? `${profile.ruleCount} 条规则` : null,
            updated ? `${updated.relative}更新` : null,
          ].filter(Boolean);
          const autoRefresh = formatAutoRefresh(profile);

          return (
            <div
              key={profile.id}
              onClick={() => onSelectProfile(profile.id)}
              className={`glass-card glass-card-hover cursor-pointer rounded-2xl px-5 py-4 transition ${
                profiles.length > 1 && selected ? "ring-1 ring-emerald-500/45" : ""
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className="truncate text-[15px] font-semibold tracking-tight text-zinc-100"
                      title={profile.urlPreview || undefined}
                    >
                      {profile.name}
                    </span>
                    {isActiveInEngine && (
                      <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-emerald-500/14 px-2.5 py-0.5 text-[11px] font-medium text-emerald-400">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                        使用中
                      </span>
                    )}
                  </div>
                  <div
                    className="mt-1 truncate font-mono-num text-[11.5px] text-zinc-400"
                    title={[updated?.full, autoRefresh].filter(Boolean).join(" · ") || undefined}
                  >
                    {metaParts.join(" · ")}
                  </div>
                </div>

                <div
                  className="flex shrink-0 items-center gap-1.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  {!isActiveInEngine && (
                    <button
                      type="button"
                      onClick={() => onActivateProfile(profile)}
                      disabled={isActivating}
                      title="切换内核使用此订阅"
                      className="lg-cta inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[11.5px] font-medium disabled:opacity-50"
                    >
                      {isActivating ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3 w-3" />
                      )}
                      {isActivating ? "切换中" : "启用"}
                    </button>
                  )}
                  {profile.hasUrl && (
                    <button
                      type="button"
                      onClick={() => onRefreshProfile(profile)}
                      disabled={refreshingId === profile.id}
                      title={profile.urlPreview ? `更新订阅（${profile.urlPreview}）` : "更新订阅"}
                      aria-label={`更新 ${profile.name}`}
                      className="lg-glass-pill flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-300 disabled:opacity-40"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${refreshingId === profile.id ? "animate-spin text-emerald-400" : ""}`}
                      />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onComposeProfile(profile.id)}
                    title="查看或导出合并后的 Clash YAML"
                    aria-label={`导出 ${profile.name}`}
                    className="lg-glass-pill flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-300"
                  >
                    <FileCode2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onRequestDelete(profile)}
                    title="移除订阅"
                    aria-label={`删除 ${profile.name}`}
                    className="lg-glass-pill flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-400 hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {info && info.totalBytes > 0 && (
                <div className="mt-3.5 border-t border-hairline pt-3">
                  <div className="flex items-center justify-between gap-2 font-mono-num text-[11.5px]">
                    <span className="text-zinc-300">
                      {formatBytes(info.usedBytes)}
                      <span className="text-zinc-500"> / {formatBytes(info.totalBytes)}</span>
                    </span>
                    <span className="shrink-0 whitespace-nowrap text-zinc-400">
                      剩余 {formatBytes(Math.max(0, info.totalBytes - info.usedBytes))}
                      {info.expireLabel ? ` · ${info.expireLabel}` : ""}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-track">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-sky-400 transition-all duration-500"
                      style={{ width: `${Math.max(2, info.pct)}%` }}
                    />
                  </div>
                </div>
              )}

              {profile.lastError && (
                <div className="mt-3 rounded-xl bg-rose-500/10 px-3 py-2 text-[11.5px] text-rose-300">
                  {profile.lastError}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {activeProfile && (
        <section className="glass-card rounded-2xl px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="text-[13.5px] font-semibold text-zinc-100">
                包含线路
              </span>
              <span className="rounded-full bg-fill px-2 py-0.5 font-mono-num text-[11px] text-zinc-400">
                {activeProfile.nodes.length}
              </span>
            </div>

            {unimportedNodes.length === 0 ? (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-emerald-500/12 px-2.5 py-1 text-[11px] font-medium text-emerald-400">
                <Check className="h-3 w-3" />
                已全部纳入监控
              </span>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onToggleSelectAll}
                  className="lg-glass-pill h-8 shrink-0 whitespace-nowrap rounded-full px-3 text-[11.5px] font-medium text-zinc-200"
                >
                  {allUnimportedSelected ? "取消全选" : `全选未监控 (${unimportedNodes.length})`}
                </button>
                <button
                  type="button"
                  onClick={onBatchImportNodes}
                  disabled={selectedIndices.size === 0 || importingNodes}
                  className="lg-cta inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[11.5px] font-medium disabled:opacity-40"
                >
                  {importingNodes ? "加入中…" : `加入监控${selectedIndices.size > 0 ? ` (${selectedIndices.size})` : ""}`}
                </button>
              </div>
            )}
          </div>

          {(showSearch || showProtoFilter) && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {showSearch && (
                <div className="relative min-w-[200px] flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                  <input
                    value={nodeQuery}
                    onChange={(e) => onNodeQueryChange(e.target.value)}
                    placeholder="搜索线路名称或地区…"
                    className="ui-field h-8 w-full text-[12px]"
                    style={{ paddingLeft: 32 }}
                  />
                </div>
              )}
              {showProtoFilter && (
                <SegmentedControl
                  label="按协议筛选线路"
                  size="sm"
                  value={protoFilter}
                  options={["all", ...availableProtos].map((proto) => ({
                    id: proto,
                    label: proto === "all" ? "全部" : proto.toUpperCase(),
                  }))}
                  onChange={onProtoFilterChange}
                />
              )}
            </div>
          )}

          <div className="mt-3 max-h-[360px] divide-y divide-[var(--hairline)] overflow-y-auto rounded-xl border border-hairline bg-well">
            {filteredNodes.length === 0 ? (
              <div className="py-8 text-center text-[12px] text-zinc-500">无匹配线路</div>
            ) : (
              filteredNodes.map((node) => {
                const checked = selectedIndices.has(node.index);
                const cleanName = stripFlag(node.name);
                return (
                  <label
                    key={`${node.index}-${node.server}:${node.port}`}
                    title={`${node.server}:${node.port}`}
                    className={`flex h-11 items-center justify-between gap-3 px-3.5 transition ${
                      node.alreadyInFleet
                        ? "cursor-default"
                        : checked
                          ? "cursor-pointer bg-emerald-500/[0.08]"
                          : "cursor-pointer hover:bg-hover"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {!node.alreadyInFleet && (
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => onToggleNode(node.index)}
                          className="h-3.5 w-3.5 shrink-0 accent-emerald-500"
                        />
                      )}
                      <span className="shrink-0 text-[16px] leading-none">{node.flag}</span>
                      <span className="truncate text-[13px] font-medium text-zinc-100">
                        {cleanName}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <span className="hidden truncate font-mono-num text-[11px] text-zinc-500 sm:inline">
                        {node.server}:{node.port}
                      </span>
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-fill px-2 py-0.5 font-mono-num text-[11px] text-zinc-400">
                        {node.ispTag}
                      </span>
                      {node.alreadyInFleet && (
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-emerald-500/14 px-2 py-0.5 text-[11px] font-medium text-emerald-400">
                          已监控
                        </span>
                      )}
                    </div>
                  </label>
                );
              })
            )}
          </div>
        </section>
      )}
    </div>
  );
};
