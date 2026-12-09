import React from "react";
import { Check, FileCode2, FileText, Layers, Loader2, Play, Plus, RefreshCw, Rss, Search, SlidersHorizontal, Trash2 } from "lucide-react";
import type { ParsedProxyPreview, SubscriptionProfile } from "../../types/subscription";
import { formatBytes, formatCheckedAt } from "../../lib/format";
import { stripFlag } from "../../lib/lines";
import { formatAutoRefresh, formatSubscriptionFormat, summarizeUserInfo } from "../../lib/subscription";
import { SegmentedControl } from "../ui/Controls";
import { CardHeader, IconButton, PillButton, RegionMark, StatusDot } from "../ui/Primitives";
import { cleanLabel, flagToCc } from "../../lib/display";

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
  const gridCols = profiles.length === 1 ? "grid-cols-1" : "grid-cols-2";

  return (
    <div className="flex flex-col gap-4">
      <div className={`grid gap-3 ${gridCols}`}>
        {profiles.map((profile) => {
          const selected = activeProfile?.id === profile.id;
          const isActiveInEngine = activeEngineProfileId === profile.id && engineRunning;
          const isActivating = activatingId === profile.id;
          const info = summarizeUserInfo(profile.userInfo);
          const updated = formatCheckedAt(profile.updatedAt);
          const autoRefresh = formatAutoRefresh(profile);
          const meta = [
            formatSubscriptionFormat(profile.format),
            `${profile.nodeCount} 条线路`,
            profile.ruleCount > 0 ? `${profile.ruleCount} 条规则` : null,
          ].filter(Boolean);
          const stats: Array<{ label: string; value: string; unit?: string }> = [];
          if (info && info.totalBytes > 0) {
            const [usedV, usedU] = splitBytes(info.usedBytes);
            const [leftV, leftU] = splitBytes(Math.max(0, info.totalBytes - info.usedBytes));
            stats.push({ label: "已用", value: usedV, unit: usedU }, { label: "剩余", value: leftV, unit: leftU });
          }
          if (info?.expireLabel) stats.push({ label: "有效期", value: info.expireLabel.replace(/^剩余 /, "") });
          stats.push({ label: "更新", value: updated ? updated.relative : "未更新" });

          return (
            <div
              key={profile.id}
              onClick={() => onSelectProfile(profile.id)}
              className={`glass-card glass-card-hover flex cursor-pointer flex-col gap-4 rounded-2xl p-5 transition ${
                profiles.length > 1 && selected ? "ring-1 ring-inset ring-[var(--sys-accent)]" : ""
              }`}
            >
              <div className="flex items-center gap-3.5">
                <span
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] ${
                    isActiveInEngine ? "bg-[var(--sys-accent)] text-[var(--sys-accent-ink)]" : "bg-fill text-zinc-300"
                  }`}
                >
                  {profile.hasUrl ? <Rss className="h-[18px] w-[18px]" /> : <FileText className="h-[18px] w-[18px]" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex h-5 items-center gap-2">
                    <span className="truncate text-[15px] font-semibold tracking-[-0.01em] text-zinc-100" title={profile.urlPreview || undefined}>
                      {cleanLabel(profile.name)}
                    </span>
                    {isActiveInEngine && (
                      <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[11.5px] font-medium text-emerald-300">
                        <StatusDot tone="emerald" />
                        使用中
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-[12px] text-zinc-500" title={[updated?.full, autoRefresh].filter(Boolean).join(" · ") || undefined}>
                    {meta.join(" · ")}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                  {!isActiveInEngine && (
                    <button
                      type="button"
                      onClick={() => onActivateProfile(profile)}
                      disabled={isActivating}
                      title="让内核使用此订阅"
                      className="lg-cta inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full pl-2.5 pr-3 text-[12px] font-medium disabled:opacity-50"
                    >
                      {isActivating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3 w-3" fill="currentColor" />}
                      {isActivating ? "切换中" : "使用"}
                    </button>
                  )}
                  {profile.hasUrl && (
                    <IconButton
                      label={`更新 ${profile.name}`}
                      title={profile.urlPreview ? `更新订阅（${profile.urlPreview}）` : "更新订阅"}
                      disabled={refreshingId === profile.id}
                      onClick={() => onRefreshProfile(profile)}
                      icon={<RefreshCw className={`h-3.5 w-3.5 ${refreshingId === profile.id ? "animate-spin" : ""}`} />}
                    />
                  )}
                  <IconButton
                    label={`导出 ${profile.name}`}
                    title="查看或导出合并后的 Clash YAML"
                    onClick={() => onComposeProfile(profile.id)}
                    icon={<FileCode2 className="h-3.5 w-3.5" />}
                  />
                  <IconButton
                    label={`删除 ${profile.name}`}
                    title="移除订阅"
                    onClick={() => onRequestDelete(profile)}
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-2.5 border-t border-hairline pt-4">
                <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${stats.length}, minmax(0, 1fr))` }}>
                  {stats.map((st) => (
                    <div key={st.label} className="min-w-0">
                      <div className="text-[11px] text-zinc-500">{st.label}</div>
                      <div className="mt-1 flex items-baseline gap-1 truncate font-mono-num">
                        <span className="text-[17px] font-semibold leading-6 tracking-[-0.01em] text-zinc-50">{st.value}</span>
                        {st.unit && <span className="text-[11.5px] text-zinc-500">{st.unit}</span>}
                      </div>
                    </div>
                  ))}
                </div>
                {info && info.totalBytes > 0 && (
                  <div className="h-1 w-full overflow-hidden rounded-full bg-track" title={`已用 ${info.pct.toFixed(1)}%`}>
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${info.pct > 90 ? "bg-rose-400" : info.pct > 75 ? "bg-amber-400" : "bg-[var(--sys-accent)]"}`}
                      style={{ width: `${Math.max(2, info.pct)}%` }}
                    />
                  </div>
                )}
              </div>

              {profile.lastError && <div className="rounded-[12px] bg-rose-500/10 px-3 py-2 text-[12px] text-rose-300">{profile.lastError}</div>}
            </div>
          );
        })}
      </div>

      {activeProfile && (
        <section className="glass-card flex flex-col gap-3 rounded-2xl p-5">
          <CardHeader
            title={
              <span className="flex items-center gap-2">
                包含线路
                <span className="font-mono-num text-[12px] font-normal text-zinc-500">{activeProfile.nodes.length}</span>
              </span>
            }
            accessory={
              unimportedNodes.length === 0 ? (
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-zinc-400">
                  <Check className="h-3.5 w-3.5 text-[var(--sys-accent)]" strokeWidth={2.6} />
                  已全部纳入监控
                </span>
              ) : (
                <>
                  <PillButton onClick={onToggleSelectAll}>
                    {allUnimportedSelected ? "取消全选" : `全选未监控 · ${unimportedNodes.length}`}
                  </PillButton>
                  <button
                    type="button"
                    onClick={onBatchImportNodes}
                    disabled={selectedIndices.size === 0 || importingNodes}
                    className="lg-cta inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium disabled:opacity-40"
                  >
                    {importingNodes ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                    {importingNodes ? "加入中…" : `加入监控${selectedIndices.size > 0 ? ` · ${selectedIndices.size}` : ""}`}
                  </button>
                </>
              )
            }
          />

          {(showSearch || showProtoFilter) && (
            <div className="flex items-center gap-2">
              {showSearch && (
                <label className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                  <input
                    value={nodeQuery}
                    onChange={(e) => onNodeQueryChange(e.target.value)}
                    placeholder="搜索线路名称或地区"
                    aria-label="搜索线路"
                    className="ui-field h-8 w-full text-[12px]"
                    style={{ paddingLeft: 30 }}
                  />
                </label>
              )}
              {showProtoFilter && (
                <SegmentedControl
                  label="按协议筛选线路"
                  size="sm"
                  value={protoFilter}
                  options={["all", ...availableProtos].map((proto) => ({ id: proto, label: proto === "all" ? "全部" : protoLabel(proto) }))}
                  onChange={onProtoFilterChange}
                />
              )}
            </div>
          )}

          <div className="max-h-[360px] overflow-y-auto rounded-[14px] bg-well shadow-[inset_0_0_0_0.5px_var(--sys-hairline)]">
            {filteredNodes.length === 0 ? (
              <div className="py-8 text-center text-[12px] text-zinc-500">无匹配线路</div>
            ) : (
              filteredNodes.map((node, idx) => {
                const checked = selectedIndices.has(node.index);
                return (
                  <label
                    key={`${node.index}-${node.server}:${node.port}`}
                    title={`${node.server}:${node.port}`}
                    className={`relative grid h-11 grid-cols-[18px_26px_minmax(0,1fr)_auto_72px] items-center gap-3 px-3.5 transition-colors ${
                      node.alreadyInFleet ? "cursor-default" : "cursor-pointer hover:bg-hover"
                    } ${idx > 0 ? "before:absolute before:inset-x-0 before:left-[47px] before:top-0 before:h-px before:scale-y-50 before:bg-hairline" : ""}`}
                  >
                    {node.alreadyInFleet ? (
                      <span className="h-[18px] w-[18px]" />
                    ) : (
                      <span
                        className={`flex h-[18px] w-[18px] items-center justify-center rounded-full transition-colors ${
                          checked ? "bg-[var(--sys-accent)] text-[var(--sys-accent-ink)]" : "shadow-[inset_0_0_0_1.5px_var(--c-label-5)]"
                        }`}
                      >
                        <input type="checkbox" checked={checked} onChange={() => onToggleNode(node.index)} className="sr-only" />
                        {checked && <Check className="h-3 w-3" strokeWidth={3} />}
                      </span>
                    )}
                    <RegionMark flag={node.flag} cc={flagToCc(node.name)} />
                    <span className="truncate text-[13px] text-zinc-100">{stripFlag(node.name)}</span>
                    <span className="truncate font-mono-num text-[11.5px] text-zinc-500">
                      {node.server}:{node.port}
                    </span>
                    <span className="flex items-center justify-end gap-1.5 whitespace-nowrap text-[11.5px]">
                      {node.alreadyInFleet ? (
                        <>
                          <StatusDot tone="emerald" />
                          <span className="text-zinc-300">已监控</span>
                        </>
                      ) : (
                        <span className="text-zinc-400">{protoLabel(node.ispTag)}</span>
                      )}
                    </span>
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

const PROTO_LABEL: Record<string, string> = {
  vless: "VLESS",
  vmess: "VMess",
  trojan: "Trojan",
  hysteria2: "Hysteria2",
  hy2: "Hysteria2",
  ss: "Shadowsocks",
  shadowsocks: "Shadowsocks",
  tuic: "TUIC",
  wireguard: "WireGuard",
};

function protoLabel(proto: string): string {
  return PROTO_LABEL[proto.toLowerCase()] ?? proto;
}

function splitBytes(bytes: number): [string, string] {
  const text = formatBytes(bytes);
  const m = text.match(/^([\d.,]+)\s*(\S+)$/);
  return m ? [m[1], m[2]] : [text, ""];
}
