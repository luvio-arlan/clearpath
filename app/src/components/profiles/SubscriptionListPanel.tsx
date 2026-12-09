import React from "react";
import {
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
import { formatSubscriptionFormat, summarizeUserInfo } from "../../lib/subscription";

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
        正在加载本地订阅库...
      </div>
    );
  }

  if (profiles.length === 0) {
    return (
      <div className="glass-card flex flex-col items-center justify-center rounded-2xl px-6 py-14 text-center">
        <Layers className="h-8 w-8 text-emerald-400" />
        <h3 className="mt-3 text-[15px] font-semibold text-zinc-100">尚未导入任何订阅或配置</h3>
        <p className="mt-1.5 max-w-md text-[12px] leading-relaxed text-zinc-400">
          支持直接输入 Clash / Mihomo 订阅链接、粘贴 Sing-box / Surge / V2Ray 节点列表，或导入本地 YAML 配置文件。所有订阅仅存于本机私有目录。
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={onOpenImport}
            className="lg-cta inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[12.5px] font-medium"
          >
            <Plus className="h-4 w-4" />
            导入首个订阅
          </button>
          <button
            type="button"
            onClick={onOpenConfig}
            className="lg-glass-pill inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[12.5px] font-medium text-zinc-200"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            先编辑自定义配置
          </button>
        </div>
      </div>
    );
  }

  const allSelected = selectedIndices.size === filteredNodes.length && filteredNodes.length > 0;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {profiles.map((profile) => {
          const selected = activeProfile?.id === profile.id;
          const isActiveInEngine = activeEngineProfileId === profile.id && engineRunning;
          const isActivating = activatingId === profile.id;
          const info = summarizeUserInfo(profile.userInfo);
          return (
            <div
              key={profile.id}
              onClick={() => onSelectProfile(profile.id)}
              className={`glass-card glass-card-hover cursor-pointer rounded-2xl p-4 transition ${
                selected ? "ring-1 ring-emerald-500/50" : ""
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-[14px] font-semibold text-zinc-100">
                      {profile.name}
                    </span>
                    {isActiveInEngine && (
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-emerald-500/20 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                        使用中
                      </span>
                    )}
                    <span className="shrink-0 whitespace-nowrap rounded-full border border-emerald-500/25 bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                      {formatSubscriptionFormat(profile.format)}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 font-mono-num text-[11px] text-zinc-400">
                    <span>{profile.nodeCount} 节点</span>
                    {profile.groupCount > 0 && <span>· {profile.groupCount} 策略组</span>}
                    {profile.ruleCount > 0 && <span>· {profile.ruleCount} 规则</span>}
                    {profile.updateIntervalHours ? (
                      <span>· 每 {profile.updateIntervalHours}h 更新</span>
                    ) : null}
                    {(() => {
                      const updated = formatCheckedAt(profile.updatedAt);
                      return updated ? (
                        <span title={updated.full}>· 更新于 {updated.relative}</span>
                      ) : null;
                    })()}
                  </div>
                  {profile.urlPreview && (
                    <div className="mt-1 truncate font-mono-num text-[11px] text-zinc-500">
                      {profile.urlPreview}
                    </div>
                  )}
                </div>

                <div
                  className="flex shrink-0 items-center gap-1"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => onActivateProfile(profile)}
                    disabled={isActivating || isActiveInEngine}
                    title={isActiveInEngine ? "澄径内核正在使用此订阅" : "使用此订阅启动 / 切换澄径内置内核"}
                    className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium transition disabled:opacity-50 ${
                      isActiveInEngine
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-sky-500/15 text-sky-300 hover:bg-sky-500/25"
                    }`}
                  >
                    {isActivating ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Play className="h-3 w-3" />
                    )}
                    {isActiveInEngine ? "已启用" : isActivating ? "切换中" : "启用"}
                  </button>
                  {profile.hasUrl && (
                    <button
                      type="button"
                      onClick={() => onRefreshProfile(profile)}
                      disabled={refreshingId === profile.id}
                      title="重新拉取订阅"
                      aria-label={`刷新 ${profile.name}`}
                      className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-hover hover:text-zinc-100 disabled:opacity-40"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${refreshingId === profile.id ? "animate-spin text-emerald-400" : ""}`}
                      />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onComposeProfile(profile.id)}
                    title="合并自定义配置并导出 Clash YAML"
                    aria-label={`合成 ${profile.name}`}
                    className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-hover hover:text-emerald-300"
                  >
                    <FileCode2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onRequestDelete(profile)}
                    title="移除订阅"
                    aria-label={`删除 ${profile.name}`}
                    className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-rose-500/15 hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {info && info.totalBytes > 0 && (
                <div className="mt-3 border-t border-hairline pt-2.5">
                  <div className="flex items-center justify-between font-mono-num text-[11px] text-zinc-400">
                    <span>
                      已用 {formatBytes(info.usedBytes)} / {formatBytes(info.totalBytes)}
                    </span>
                    {info.expireLabel && (
                      <span className="shrink-0 whitespace-nowrap text-zinc-300">
                        {info.expireLabel}
                      </span>
                    )}
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-track">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-sky-400"
                      style={{ width: `${Math.max(2, info.pct)}%` }}
                    />
                  </div>
                </div>
              )}

              {profile.lastError && (
                <div className="mt-2.5 rounded-lg bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
                  上次刷新异常：{profile.lastError}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {activeProfile && (
        <div className="glass-card rounded-2xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[13.5px] font-semibold text-zinc-100">
                节点清单 · {activeProfile.name}
              </div>
              <div className="mt-0.5 text-[11.5px] text-zinc-400">
                勾选节点一键接入 Clearpath 观测列表（实时延迟 / 稳定性 / IP 纯净度监控）
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onToggleSelectAll}
                className="lg-glass-pill h-8 shrink-0 whitespace-nowrap rounded-full px-3 text-[11.5px] font-medium text-zinc-200"
              >
                {allSelected ? "取消全选" : `全选 (${filteredNodes.length})`}
              </button>
              <button
                type="button"
                onClick={onBatchImportNodes}
                disabled={selectedIndices.size === 0 || importingNodes}
                className="lg-cta inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium disabled:opacity-40"
              >
                {importingNodes ? "接入中..." : `接入所选节点 (${selectedIndices.size})`}
              </button>
            </div>
          </div>

          <div className="mt-3.5 flex flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
              <input
                value={nodeQuery}
                onChange={(e) => onNodeQueryChange(e.target.value)}
                placeholder="搜索节点名称、地区或主机地址..."
                className="w-full rounded-lg border border-hairline bg-well py-1.5 pl-8 pr-3 text-[12px] text-zinc-100 outline-none focus:border-emerald-500/50"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {["all", ...availableProtos].map((proto) => (
                <button
                  key={proto}
                  type="button"
                  onClick={() => onProtoFilterChange(proto)}
                  className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                    protoFilter === proto
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "bg-fill text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {proto === "all" ? "全部协议" : proto.toUpperCase()}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-3 max-h-[340px] space-y-1.5 overflow-y-auto pr-1">
            {filteredNodes.length === 0 ? (
              <div className="py-8 text-center text-[12px] text-zinc-500">无匹配节点</div>
            ) : (
              filteredNodes.map((node) => {
                const checked = selectedIndices.has(node.index);
                return (
                  <label
                    key={`${node.index}-${node.server}:${node.port}`}
                    className={`flex cursor-pointer items-center justify-between gap-3 rounded-xl border px-3 py-2.5 transition ${
                      checked
                        ? "border-emerald-500/40 bg-emerald-500/[0.08]"
                        : "border-hairline bg-well hover:bg-hover"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => onToggleNode(node.index)}
                        className="h-3.5 w-3.5 accent-emerald-500"
                      />
                      <span className="shrink-0 text-[16px] leading-none">{node.flag}</span>
                      <div className="min-w-0">
                        <div className="truncate text-[12.5px] font-medium text-zinc-100">
                          {node.name}
                        </div>
                        <div className="truncate font-mono-num text-[11px] text-zinc-400">
                          {node.server}:{node.port}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="shrink-0 whitespace-nowrap rounded-full border border-hairline bg-fill px-2 py-0.5 font-mono-num text-[11px] text-zinc-300">
                        {node.ispTag}
                      </span>
                      {node.alreadyInFleet && (
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                          已接入
                        </span>
                      )}
                    </div>
                  </label>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
