import React, { useMemo, useState } from "react";
import { Check, Copy, Gauge, Moon, Power, RefreshCw, ShieldCheck, Sun, Wifi } from "lucide-react";
import { RegionMark } from "../components/ui/RegionMark";
import { StatusBadge } from "../components/StatusBadge";
import { SegmentedControl } from "../components/ui/Controls";
import { useTransientFlag } from "../hooks/useTransientFlag";
import { copyText } from "../lib/clipboard";
import { buildNodeSwitchLabelMap, formatNodeSwitchLabel, formatSpeedInline } from "../lib/format";
import { api } from "../lib/tauri";
import { latencyGrade, LATENCY_TEXT } from "../lib/latency";
import { lineHeadline } from "../lib/lines";
import type { ThemeId } from "../lib/theme";
import type { AppSettings, AppSettingsPatch, NodeConfig, TelemetrySnapshot } from "../types/telemetry";
import pkg from "../../package.json";

interface TrayContextMenuProps {
  nodes: NodeConfig[];
  activeNode: NodeConfig;
  isDemo: boolean;
  theme: ThemeId;
  supportsTrayTitle?: boolean;
  snapshot: TelemetrySnapshot | null;
  settings: AppSettings | null;
  availableUpdateTag?: string | null;
  onSelectNode: (id: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  onSaveSettings: (patch: AppSettingsPatch) => Promise<void>;
}

const JUMP_ITEMS = [
  { tab: "overview", label: "驾驶舱", icon: Gauge, tone: "bg-emerald-500/15 text-emerald-400" },
  { tab: "wifi", label: "Wi-Fi", icon: Wifi, tone: "bg-sky-500/15 text-sky-400" },
  { tab: "shield", label: "防泄露", icon: ShieldCheck, tone: "bg-emerald-500/15 text-emerald-400" },
] as const;

const TRAY_OPTIONS = [
  { id: "speed-rtt", label: "网速+延迟" },
  { id: "rtt-only", label: "仅延迟" },
  { id: "dot-only", label: "极简" },
] as const;

const THEME_OPTIONS = [
  {
    id: "obsidian",
    label: (
      <span className="inline-flex items-center gap-1">
        <Moon className="h-3 w-3 text-sky-400" />
        曜石黑
      </span>
    ),
  },
  {
    id: "titanium",
    label: (
      <span className="inline-flex items-center gap-1">
        <Sun className="h-3 w-3 text-amber-400" />
        简洁白
      </span>
    ),
  },
] as const satisfies ReadonlyArray<{ id: ThemeId; label: React.ReactNode }>;

const PrefRow: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex items-center justify-between gap-2">
    <span className="whitespace-nowrap text-[12px] font-medium text-zinc-400">{label}</span>
    {children}
  </div>
);

export const TrayContextMenu: React.FC<TrayContextMenuProps> = ({
  nodes,
  activeNode,
  isDemo,
  theme,
  supportsTrayTitle = true,
  snapshot,
  settings,
  availableUpdateTag = null,
  onSelectNode,
  onRefresh,
  onSaveSettings,
}) => {
  const labels = useMemo(() => buildNodeSwitchLabelMap(nodes), [nodes]);
  const [copied, flashCopied] = useTransientFlag(1500, activeNode.id);
  const [refreshed, flashRefreshed] = useTransientFlag(1200);
  const [refreshing, setRefreshing] = useState(false);

  const nodeAddr = `${activeNode.host}:${activeNode.vlessPort}`;
  const downBps = snapshot?.localShield.mihomoConnected
    ? snapshot.localShield.localDownBps
    : snapshot?.xui.netDownBps ?? 0;
  const score = snapshot?.healthScore ?? (isDemo ? 98 : "--");
  const live = snapshot?.subscription ?? null;
  const hostless = activeNode.id === "__demo__" && Boolean(live);
  const head = hostless && live ? lineHeadline(live) : null;
  const isDirect = Boolean(snapshot?.localShield.mihomoConnected && snapshot.localShield.mode === "direct");
  const title = head?.title ?? `${activeNode.city} · ${activeNode.ispTag}`;

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
      flashRefreshed();
    } catch {
    } finally {
      setRefreshing(false);
    }
  };

  const handleCopyAddr = async () => {
    if (await copyText(nodeAddr)) flashCopied();
  };

  return (
    <div className="flex h-full flex-col gap-2">
      <section className="glass-card flex min-h-0 flex-col rounded-2xl px-3 py-2.5">
        <div className="flex shrink-0 items-center gap-2">
          {head ? <RegionMark cc={head.cc} /> : <RegionMark flag={activeNode.flag} />}
          <span title={title} className="min-w-0 flex-1 truncate text-[13.5px] font-semibold tracking-tight text-zinc-100">
            {title}
          </span>
          {isDirect ? (
            <StatusBadge status="degraded" label="直连模式" />
          ) : hostless && live && !live.mihomoConnected ? (
            <StatusBadge status="idle" label="未开启" />
          ) : (
            <StatusBadge status={snapshot?.healthStatus ?? "demo"} label={isDemo && !hostless ? `演示 ${score}` : `${score}分`} />
          )}
        </div>

        <div className="mt-2 flex shrink-0 items-center gap-1.5">
          {head ? (
            <span className="min-w-0 flex-1 truncate px-0.5 text-[11.5px] text-zinc-400">{head.subtitle}</span>
          ) : (
          <button
            type="button"
            onClick={handleCopyAddr}
            title="复制节点地址"
            className="group -ml-1 inline-flex min-w-0 flex-1 items-center gap-1 rounded-md px-1 py-0.5 font-mono-num text-[11.5px] text-zinc-400 transition hover:bg-hover hover:text-zinc-200"
          >
            {copied ? (
              <Check className="h-3 w-3 shrink-0 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3 shrink-0 text-zinc-500 group-hover:text-zinc-300" />
            )}
            <span className={`truncate ${copied ? "text-emerald-400" : ""}`}>{copied ? "已复制地址" : nodeAddr}</span>
          </button>
          )}
          <span className="inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-well px-2 font-mono-num text-[11.5px] text-zinc-300">
            <span className={`font-medium ${LATENCY_TEXT[latencyGrade(snapshot?.rttMs)]}`}>
              {snapshot?.rttMs != null ? `${Math.round(snapshot.rttMs)}ms` : "离线"}
            </span>
            <span className="text-zinc-500">·</span>
            <span>↓{formatSpeedInline(downBps)}</span>
          </span>
          <button
            type="button"
            onClick={handleRefresh}
            title="立即刷新遥测"
            aria-label="立即刷新遥测"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-well text-emerald-400 transition hover:bg-hover"
          >
            {refreshed ? (
              <Check className="h-3 w-3" />
            ) : (
              <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
            )}
          </button>
        </div>

        {nodes.length > 1 && (
          <div className="scrollbar-none mt-2.5 flex min-h-0 max-h-[44px] flex-wrap gap-1.5 overflow-y-auto border-t border-hairline pt-2.5">
            {nodes.map((n) => {
              const selected = !isDemo && n.id === activeNode.id;
              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => onSelectNode(n.id)}
                  title={`${n.city}${n.ispTag ? ` · ${n.ispTag}` : ""} · ${n.host}`}
                  className={`inline-flex h-6 max-w-full items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11.5px] font-medium transition ${
                    selected
                      ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/35"
                      : "bg-fill text-zinc-400 hover:bg-hover hover:text-zinc-200"
                  }`}
                >
                                    <span className="min-w-0 truncate">{formatNodeSwitchLabel(n, labels)}</span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <div className="grid shrink-0 grid-cols-3 gap-2">
        {JUMP_ITEMS.map(({ tab, label, icon: Icon, tone }) => (
          <button
            key={tab}
            type="button"
            onClick={() => api.openMainTab(tab).catch(() => {})}
            className="glass-card glass-card-hover flex h-10 items-center justify-center gap-1.5 rounded-xl"
          >
            <span className={`flex h-6 w-6 items-center justify-center rounded-md ${tone}`}>
              <Icon className="h-3.5 w-3.5" />
            </span>
            <span className="whitespace-nowrap text-[12px] font-medium text-zinc-200">{label}</span>
          </button>
        ))}
      </div>

      <section className="glass-card shrink-0 space-y-2 rounded-2xl px-3 py-2.5">
        {supportsTrayTitle && (
          <PrefRow label="状态栏">
            <SegmentedControl
              label="状态栏显示"
              size="sm"
              value={settings?.trayDisplay ?? "speed-rtt"}
              options={TRAY_OPTIONS}
              onChange={(trayDisplay) => onSaveSettings({ trayDisplay })}
            />
          </PrefRow>
        )}
        <PrefRow label="主题">
          <SegmentedControl
            label="主题"
            size="sm"
            value={theme}
            options={THEME_OPTIONS}
            onChange={(next) => onSaveSettings({ theme: next })}
          />
        </PrefRow>
      </section>

      <footer className="mt-auto flex shrink-0 items-center justify-between gap-2 px-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="whitespace-nowrap font-mono-num text-[11.5px] text-zinc-500">Clearpath v{pkg.version}</span>
          {availableUpdateTag && (
            <button
              type="button"
              onClick={() => api.openMainTab("settings").catch(() => {})}
              title={`发现新版本 ${availableUpdateTag}，前往设置一键更新`}
              className="whitespace-nowrap rounded-full bg-emerald-500/15 px-1.5 py-0.5 font-mono-num text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-500/25"
            >
              升级 {availableUpdateTag}
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => api.quitApp().catch(() => {})}
          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1 text-[12px] font-medium text-zinc-400 transition hover:bg-rose-500/15 hover:text-rose-300"
        >
          <Power className="h-3 w-3" />
          退出
        </button>
      </footer>
    </div>
  );
};
