import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Gauge,
  Link2,
  Minimize2,
  Moon,
  Power,
  RefreshCw,
  ShieldCheck,
  Sun,
  Terminal,
  Wifi,
} from "lucide-react";
import { StatusBadge } from "../components/StatusBadge";
import { copyText } from "../lib/clipboard";
import { formatSpeedInline } from "../lib/format";
import { api } from "../lib/tauri";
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
  onSelectNode: (id: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  onSaveSettings: (patch: AppSettingsPatch) => Promise<void>;
}

type CopyFeedback = "sub" | "addr" | null;
type RefreshFeedback = "idle" | "spinning" | "done";

const JUMP_ITEMS: Array<{
  tab: "overview" | "wifi" | "shield" | "audit";
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  accent: string;
}> = [
  { tab: "overview", label: "驾驶舱", icon: Gauge, accent: "text-emerald-400" },
  { tab: "wifi", label: "Wi-Fi", icon: Wifi, accent: "text-sky-400" },
  { tab: "shield", label: "防泄露", icon: ShieldCheck, accent: "text-emerald-400" },
  { tab: "audit", label: "节点审计", icon: Terminal, accent: "text-amber-400" },
];

const TRAY_OPTIONS: Array<{ value: "speed-rtt" | "rtt-only" | "dot-only"; label: string }> = [
  { value: "speed-rtt", label: "网速+延迟" },
  { value: "rtt-only", label: "仅延迟" },
  { value: "dot-only", label: "极简" },
];

const THEME_OPTIONS: Array<{
  value: ThemeId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { value: "obsidian", label: "曜石黑", icon: Moon },
  { value: "titanium", label: "钛空银", icon: Sun },
];

export const TrayContextMenu: React.FC<TrayContextMenuProps> = ({
  nodes,
  activeNode,
  isDemo,
  theme,
  supportsTrayTitle = true,
  snapshot,
  settings,
  onSelectNode,
  onRefresh,
  onSaveSettings,
}) => {
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedback>(null);
  const [refreshState, setRefreshState] = useState<RefreshFeedback>("idle");
  const copyTimerRef = useRef<number | null>(null);
  const refreshTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (refreshTimerRef.current !== null) window.clearTimeout(refreshTimerRef.current);
    };
  }, []);

  const downBps = snapshot?.localShield.mihomoConnected
    ? snapshot.localShield.localDownBps
    : snapshot?.xui.netDownBps ?? 0;

  const primaryClient = snapshot?.clients[0];
  const subUrl = primaryClient?.subUrl || activeNode.subUrl || "";
  const nodeAddr = `${activeNode.host}:${activeNode.vlessPort}`;
  const currentTrayMode = settings?.trayDisplay ?? "speed-rtt";

  const flashCopy = (kind: Exclude<CopyFeedback, null>) => {
    setCopyFeedback(kind);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopyFeedback((prev) => (prev === kind ? null : prev));
      copyTimerRef.current = null;
    }, 1500);
  };

  const handleRefresh = async () => {
    if (refreshState === "spinning") return;
    setRefreshState("spinning");
    try {
      await onRefresh();
    } finally {
      setRefreshState("done");
      if (refreshTimerRef.current !== null) window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = window.setTimeout(() => {
        setRefreshState("idle");
        refreshTimerRef.current = null;
      }, 1200);
    }
  };

  const handleCopySub = async () => {
    if (!subUrl || !(await copyText(subUrl))) return;
    flashCopy("sub");
  };

  const handleCopyAddr = async () => {
    if (!(await copyText(nodeAddr))) return;
    flashCopy("addr");
  };

  const handleJump = (tab: "overview" | "wifi" | "shield" | "audit") => {
    api.openMainTab(tab).catch(() => {});
  };

  const handleCollapse = () => {
    api.collapseToTray().catch(() => {});
    api.hidePopover().catch(() => {});
  };

  const handleQuit = () => {
    api.quitApp().catch(() => {});
  };

  return (
    <div className="flex h-full w-full flex-col justify-between gap-2 text-zinc-100">
      {/* Compact Live Status Header */}
      <div className="glass-card rounded-xl px-2.5 py-2">
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 text-[14px] leading-none">{activeNode.flag}</span>
            <span className="truncate text-[12px] font-semibold tracking-tight text-zinc-100">
              {activeNode.city} · {activeNode.ispTag}
            </span>
          </div>
          <span className="shrink-0 whitespace-nowrap">
            <StatusBadge
              status={snapshot?.healthStatus ?? "demo"}
              label={
                isDemo
                  ? `演示 ${snapshot?.healthScore ?? 98}`
                  : `${snapshot?.healthScore ?? "--"}分`
              }
            />
          </span>
        </div>

        <div className="mt-1.5 flex items-center justify-between gap-1.5">
          <span
            title={nodeAddr}
            className="truncate font-mono-num text-[10px] text-zinc-500"
          >
            {nodeAddr}
          </span>
          <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-white/8 bg-black/25 px-1.5 py-0.5 font-mono-num text-[10px] text-zinc-300">
            <span className="text-emerald-400">
              {snapshot?.rttMs != null ? `${Math.round(snapshot.rttMs)}ms` : "离线"}
            </span>
            <span className="text-zinc-500">·</span>
            <span>↓{formatSpeedInline(downBps)}</span>
          </span>
        </div>
      </div>

      {/* Quick Node Switcher (multi-node only) */}
      {nodes.length > 1 && (
        <div className="flex max-h-[54px] flex-wrap gap-1 overflow-y-auto px-0.5">
          {nodes.map((n) => {
            const selected = !isDemo && n.id === activeNode.id;
            return (
              <button
                key={n.id}
                onClick={() => onSelectNode(n.id)}
                title={`${n.city} · ${n.host}`}
                className={`inline-flex max-w-[116px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-0.5 text-[10.5px] font-medium transition ${
                  selected
                    ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-200"
                    : "border-white/8 bg-white/5 text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
                }`}
              >
                <span className="shrink-0">{n.flag}</span>
                <span className="truncate">{n.city}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Quick Jump Grid */}
      <div className="grid grid-cols-2 gap-1.5">
        {JUMP_ITEMS.map(({ tab, label, icon: Icon, accent }) => (
          <button
            key={tab}
            onClick={() => handleJump(tab)}
            className="flex items-center gap-2 rounded-xl border border-white/8 bg-white/5 px-2.5 py-2 text-[11.5px] font-medium text-zinc-200 transition hover:border-white/12 hover:bg-white/10"
          >
            <Icon className={`h-3.5 w-3.5 shrink-0 ${accent}`} />
            <span className="shrink-0 whitespace-nowrap">{label}</span>
          </button>
        ))}
      </div>

      {/* Practical Actions List */}
      <div className="glass-card rounded-xl p-1">
        <button
          onClick={handleRefresh}
          className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-[11.5px] font-medium text-zinc-200 transition hover:bg-white/10"
        >
          <span className="flex items-center gap-2">
            {refreshState === "done" ? (
              <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            ) : (
              <RefreshCw
                className={`h-3.5 w-3.5 shrink-0 text-emerald-400 ${
                  refreshState === "spinning" ? "animate-spin" : ""
                }`}
              />
            )}
            <span className="whitespace-nowrap">立即刷新遥测</span>
          </span>
          {refreshState === "done" && (
            <span className="shrink-0 whitespace-nowrap text-[10px] text-emerald-400">
              已更新
            </span>
          )}
        </button>

        <button
          onClick={handleCopySub}
          disabled={!subUrl}
          className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-[11.5px] font-medium text-zinc-200 transition hover:bg-white/10 disabled:opacity-45"
        >
          <span className="flex items-center gap-2">
            {copyFeedback === "sub" ? (
              <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            ) : (
              <Link2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            )}
            <span className="whitespace-nowrap">复制订阅链接</span>
          </span>
          {copyFeedback === "sub" && (
            <span className="shrink-0 whitespace-nowrap text-[10px] text-emerald-400">
              已复制
            </span>
          )}
        </button>

        <button
          onClick={handleCopyAddr}
          className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-[11.5px] font-medium text-zinc-200 transition hover:bg-white/10"
        >
          <span className="flex items-center gap-2">
            {copyFeedback === "addr" ? (
              <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            )}
            <span className="whitespace-nowrap">复制节点地址</span>
          </span>
          {copyFeedback === "addr" && (
            <span className="shrink-0 whitespace-nowrap text-[10px] text-emerald-400">
              已复制
            </span>
          )}
        </button>

        <div className="my-0.5 border-t border-white/6" />

        <button
          onClick={handleCollapse}
          className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-[11.5px] font-medium text-zinc-200 transition hover:bg-white/10"
        >
          <span className="flex items-center gap-2">
            <Minimize2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            <span className="whitespace-nowrap">
              {supportsTrayTitle ? "收缩到状态栏" : "收起至系统托盘"}
            </span>
          </span>
        </button>
      </div>

      {/* Inline Quick Toggles */}
      <div className="glass-card space-y-1.5 rounded-xl px-2.5 py-2">
        {supportsTrayTitle && (
          <div className="flex items-center justify-between gap-2">
            <span className="shrink-0 whitespace-nowrap text-[10.5px] font-medium text-zinc-400">
              状态栏
            </span>
            <div className="flex rounded-lg bg-black/30 p-0.5 text-[10px]">
              {TRAY_OPTIONS.map((opt) => {
                const active = currentTrayMode === opt.value;
                return (
                  <button
                    key={opt.value}
                    onClick={() => onSaveSettings({ trayDisplay: opt.value })}
                    className={`shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 font-medium transition ${
                      active
                        ? "bg-white/12 text-zinc-100"
                        : "text-zinc-500 hover:text-zinc-300"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          <span className="shrink-0 whitespace-nowrap text-[10.5px] font-medium text-zinc-400">
            主题
          </span>
          <div className="flex rounded-lg bg-black/30 p-0.5 text-[10px]">
            {THEME_OPTIONS.map(({ value, label, icon: Icon }) => {
              const active = theme === value;
              return (
                <button
                  key={value}
                  onClick={() => onSaveSettings({ theme: value })}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 font-medium transition ${
                    active
                      ? "bg-white/12 text-zinc-100"
                      : "text-zinc-500 hover:text-zinc-300"
                  }`}
                >
                  <Icon
                    className={`h-2.5 w-2.5 shrink-0 ${
                      value === "titanium" ? "text-amber-500" : "text-sky-400"
                    }`}
                  />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Footer Row */}
      <div className="flex items-center justify-between border-t border-white/8 px-1 pt-1.5">
        <span className="shrink-0 whitespace-nowrap font-mono-num text-[10.5px] text-zinc-500">
          v{pkg.version}
        </span>
        <button
          onClick={handleQuit}
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-400 transition hover:bg-rose-500/15 hover:text-rose-300"
        >
          <Power className="h-3 w-3 shrink-0" />
          <span>退出</span>
        </button>
      </div>
    </div>
  );
};
