import type React from "react";
import { Check, FileCode2, FileText, Loader2, Play, Plus, RefreshCw, Rss, Search, SlidersHorizontal, Trash2 } from "lucide-react";
import type { ParsedProxyPreview, SubscriptionProfile } from "../../types/subscription";
import { formatBytes, formatCheckedAt } from "../../lib/format";
import { stripFlag } from "../../lib/lines";
import { billingModeTag, formatAutoRefresh, formatSubscriptionFormat, isQuotaOverrideEmpty, summarizeUserInfo } from "../../lib/subscription";
import { FirstSubscription } from "./FirstSubscription";
import { Select } from "../ui/Select";
import { PagedList } from "../ui/PagedList";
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
  onSelectProfile: (profileId: string) => void;
  onActivateProfile: (profile: SubscriptionProfile) => void;
  onRefreshProfile: (profile: SubscriptionProfile) => void;
  onCalibrateProfile: (profile: SubscriptionProfile) => void;
  onComposeProfile: (profileId: string) => void;
  onRequestDelete: (profile: SubscriptionProfile) => void;
  onNodeQueryChange: (q: string) => void;
  onProtoFilterChange: (proto: string) => void;
  onToggleNode: (index: number) => void;
  onToggleSelectAll: () => void;
  onBatchImportNodes: () => void;
}

const BatchActions: React.FC<
  Pick<SubscriptionListPanelProps, "filteredNodes" | "selectedIndices" | "importingNodes" | "onToggleSelectAll" | "onBatchImportNodes">
> = ({ filteredNodes, selectedIndices, importingNodes, onToggleSelectAll, onBatchImportNodes }) => {
  const available = filteredNodes.filter((n) => !n.alreadyInFleet);
  const visibleSelected = available.filter((n) => selectedIndices.has(n.index)).length;
  const hidden = selectedIndices.size - visibleSelected;
  if (!available.length && !selectedIndices.size) {
    return filteredNodes.length > 0 ? (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-zinc-400">
        <Check className="h-3.5 w-3.5 text-[var(--sys-accent)]" strokeWidth={2.6} />
        已全部纳入监控
      </span>
    ) : null;
  }
  return (
    <>
      {hidden > 0 && (
        <span role="status" className="mr-1 text-[12px] text-zinc-400">
          含筛选外 {hidden} 条
        </span>
      )}
      {available.length > 0 && (
        <PillButton disabled={importingNodes} onClick={onToggleSelectAll}>
          {visibleSelected === available.length ? "取消当前全选" : `全选未监控 · ${available.length}`}
        </PillButton>
      )}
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
  );
};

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
  onSelectProfile,
  onActivateProfile,
  onRefreshProfile,
  onCalibrateProfile,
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

  if (profiles.length === 0) return <FirstSubscription onImport={onOpenImport} />;

  const showSearch = (activeProfile?.nodes.length ?? 0) > 6 || Boolean(nodeQuery.trim());
  const showProtoFilter = availableProtos.length > 1;
  const running = engineRunning ? profiles.find((p) => p.id === activeEngineProfileId) : null;
  const ordered = running ? [running, ...profiles.filter((p) => p !== running)] : profiles;
  const gridCols = profiles.length === 1 ? "grid-cols-1" : "grid-cols-1 min-[1060px]:grid-cols-2";

  return (
    <div className="flex flex-col gap-4">
      <div className={`grid gap-[var(--stack-gap)] ${gridCols}`}>
        {ordered.map((profile) => {
          const selected = activeProfile?.id === profile.id;
          const isActiveInEngine = profile === running;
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
          const hasQuotaOverride = !isQuotaOverrideEmpty(profile.quotaOverride);
          if (info && info.totalBytes > 0) {
            const [usedV, usedU] = splitBytes(info.usedBytes);
            const [leftV, leftU] = splitBytes(Math.max(0, info.totalBytes - info.usedBytes));
            const modeTag = billingModeTag(profile.quotaOverride);
            const usedLabel = modeTag ? `已用 · ${modeTag}` : "已用";
            stats.push({ label: usedLabel, value: usedV, unit: usedU }, { label: "剩余", value: leftV, unit: leftU });
          }
          if (info?.expireLabel) stats.push({ label: "有效期", value: info.expireLabel.replace(/^剩余 /, "") });
          stats.push({ label: "更新", value: updated ? updated.relative : "未更新" });

          return (
            <div
              key={profile.id}
              className={`glass-card glass-card-hover relative flex min-w-0 flex-col gap-4 rounded-2xl p-5 transition ${
                isActiveInEngine ? "ring-1 ring-inset ring-emerald-500/30" : ""
              }`}
            >
              {profiles.length > 1 && (
                <button
                  type="button"
                  aria-label={`查看 ${cleanLabel(profile.name)} 的线路`}
                  aria-pressed={selected}
                  onClick={() => onSelectProfile(profile.id)}
                  className="absolute inset-0 rounded-2xl"
                />
              )}
              <div className="flex items-center gap-3.5">
                <span
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] ${
                    isActiveInEngine ? "bg-[var(--sys-accent)] text-[var(--sys-accent-ink)]" : "bg-fill text-zinc-300"
                  }`}
                >
                  {profile.hasUrl ? <Rss className="h-[18px] w-[18px]" /> : <FileText className="h-[18px] w-[18px]" />}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-[4px]">
                  <div className="flex h-[21px] items-center gap-2">
                    <span className="relative z-10 truncate text-[15px] font-semibold tracking-[-0.01em] text-zinc-100" title={profile.urlPreview || undefined}>
                      {cleanLabel(profile.name)}
                    </span>
                    {isActiveInEngine && (
                      <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[11.5px] font-medium text-emerald-300">
                        <StatusDot tone="emerald" />
                        使用中
                      </span>
                    )}
                  </div>
                  <div className="truncate text-[12px] text-zinc-500" title={[updated?.full, autoRefresh].filter(Boolean).join(" · ") || undefined}>
                    {meta.join(" · ")}
                  </div>
                </div>
                <div className="relative flex shrink-0 items-center gap-1.5">
                  {!isActiveInEngine && (
                    <button
                      type="button"
                      onClick={() => onActivateProfile(profile)}
                      disabled={activatingId !== null}
                      title="启用这份订阅并连接"
                      className="lg-cta inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full pl-2.5 pr-3 text-[12px] font-medium disabled:opacity-50"
                    >
                      {isActivating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3 w-3" fill="currentColor" />}
                      {isActivating ? "连接中" : engineRunning ? "切换" : "连接"}
                    </button>
                  )}
                  <IconButton
                    label={`校准 ${profile.name} 的流量与到期日`}
                    title={hasQuotaOverride ? "已自定义流量/到期校准，点击修改" : "校准已用流量、双向计费与到期日"}
                    disabled={refreshingId === profile.id}
                    onClick={() => onCalibrateProfile(profile)}
                    icon={<SlidersHorizontal className={`h-3.5 w-3.5 ${hasQuotaOverride ? "text-[var(--sys-accent)]" : ""}`} />}
                  />
                  {profile.hasUrl && (
                    <IconButton
                      label={`更新 ${profile.name}`}
                      title={profile.urlPreview ? `更新订阅（${profile.urlPreview}）` : "更新订阅"}
                      disabled={refreshingId !== null}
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
                    disabled={refreshingId === profile.id || activatingId === profile.id}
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
                  <div className="relative z-10 h-1 w-full overflow-hidden rounded-full bg-track" title={`已用 ${info.pct.toFixed(1)}%`}>
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${info.pct > 90 ? "bg-rose-400" : info.pct > 75 ? "bg-amber-400" : "bg-[var(--sys-accent)]"}`}
                      style={{ width: `${info.pct}%` }}
                    />
                  </div>
                )}
              </div>

              {profile.lastError && (
                <div
                  role="status"
                  title={profile.lastError}
                  className="relative z-10 rounded-xl bg-amber-500/10 px-3 py-2 text-[12px] leading-5 text-amber-300 [overflow-wrap:anywhere]"
                >
                  {profile.lastError}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {activeProfile && (
        <section className="glass-card flex flex-col gap-4 rounded-2xl p-5">
          <CardHeader
            title={
              <span className="flex min-w-0 items-center gap-2">
                <span className="shrink-0">订阅线路</span>
                <span className="font-mono-num text-[12px] font-normal text-zinc-500">{activeProfile.nodes.length}</span>
                {profiles.length > 1 && (
                  <span className="truncate text-[12px] font-normal text-zinc-400" title={cleanLabel(activeProfile.name)}>
                    {cleanLabel(activeProfile.name)}
                  </span>
                )}
              </span>
            }
            accessory={
              <BatchActions
                filteredNodes={filteredNodes}
                selectedIndices={selectedIndices}
                importingNodes={importingNodes}
                onToggleSelectAll={onToggleSelectAll}
                onBatchImportNodes={onBatchImportNodes}
              />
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
                <Select
                  aria-label="按协议筛选线路"
                  size="md"
                  className="w-[132px] shrink-0"
                  value={protoFilter}
                  options={["all", ...availableProtos].map((proto) => ({ value: proto, label: proto === "all" ? "全部协议" : protoLabel(proto) }))}
                  onChange={onProtoFilterChange}
                />
              )}
            </div>
          )}

          <div className="flex max-h-[360px] flex-col overflow-hidden rounded-[14px] bg-well shadow-[inset_0_0_0_0.5px_var(--sys-hairline)]">
            {filteredNodes.length === 0 ? (
              <div className="py-8 text-center text-[12px] text-zinc-500">无匹配线路</div>
            ) : (
              <PagedList key={JSON.stringify([activeProfile.id, activeProfile.updatedAt, nodeQuery, protoFilter])} rows={filteredNodes} divided={false}>
                {(node, idx) => {
                  const checked = selectedIndices.has(node.index);
                  return (
                    // biome-ignore lint/a11y/noLabelWithoutControl: 已在库中的节点不渲染复选框，其余分支 label 内含 input
                    <label
                      key={`${node.index}-${node.server}:${node.port}`}
                      title={`${node.server}:${node.port}`}
                      className={`relative grid h-[44px] grid-cols-[18px_26px_minmax(0,1fr)_auto_72px] items-center gap-3 px-3.5 transition-colors ${
                        node.alreadyInFleet ? "cursor-default" : "cursor-pointer focus-within:bg-hover hover:bg-hover"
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
                          <input
                            type="checkbox"
                            disabled={importingNodes}
                            checked={checked}
                            onChange={() => onToggleNode(node.index)}
                            className="sr-only"
                            aria-label={stripFlag(node.name) || `线路 ${node.index + 1}`}
                          />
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
                }}
              </PagedList>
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
  return m?.[1] && m[2] ? [m[1], m[2]] : [text, ""];
}
