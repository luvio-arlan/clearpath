import React, { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Activity,
  Check,
  Copy,
  Maximize2,
  ShieldCheck,
  ShieldAlert,
  Sparkles,
  Zap,
} from "lucide-react";
import { useTelemetry } from "../hooks/useTelemetry";
import { SparklineChart } from "../components/SparklineChart";
import { StatusBadge } from "../components/StatusBadge";
import { TrayHoverCard } from "./TrayHoverCard";

const LiquidTooltipLayer = lazy(() => import("../components/LiquidTooltipLayer").then((m) => ({ default: m.LiquidTooltipLayer })));
const TrayContextMenu = lazy(() => import("./TrayContextMenu").then((m) => ({ default: m.TrayContextMenu })));
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { isWindowsPlatform } from "../lib/platform";
import { useTransientFlag } from "../hooks/useTransientFlag";
import { copyText } from "../lib/clipboard";
import { summarizeQuota } from "../lib/quota";
import { formatTagVersion } from "../lib/updater";
import type { GitHubReleaseInfo } from "../types/telemetry";
import {
  daysUntilReset,
  formatBytes,
  formatSpeed,
  formatSpeedInline,
} from "../lib/format";

type PopoverMotionPhase = "idle" | "open" | "closing";
type PopoverMode = "hud" | "menu" | "hover";
type PopoverPlacement = "top" | "bottom";

interface PopoverVisibilityPayload {
  open: boolean;
  anchorX?: number;
  mode?: string;
  placement?: "top" | "bottom" | string;
}

function resolveInitialMode(): PopoverMode {
  const m = new URLSearchParams(window.location.search).get("mode");
  if (m === "menu") return "menu";
  if (m === "hover") return "hover";
  return "hud";
}

export const PopoverHud: React.FC = () => {
  const {
    nodes,
    activeNode,
    isDemo,
    theme,
    platformInfo,
    snapshot,
    settings,
    isProbing,
    selectNode,
    runFullProbe,
    saveSettings,
    refreshNow,
  } = useTelemetry({ lightweight: true });
  const [channel, setChannel] = useState<"local" | "vps">("local");
  const [copied, flashCopied] = useTransientFlag(1800, activeNode.id);
  const [motionPhase, setMotionPhase] = useState<PopoverMotionPhase>("idle");
  const [anchorX, setAnchorX] = useState(50);
  const [mode, setMode] = useState<PopoverMode>(resolveInitialMode);
  const [availableUpdateTag, setAvailableUpdateTag] = useState<string | null>(null);
  const [placement, setPlacement] = useState<PopoverPlacement>(() =>
    isWindowsPlatform(platformInfo) ? "bottom" : "top"
  );

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    subscribeEvent<GitHubReleaseInfo>("cockpit://update-available", (info) => {
      if (!active || !info.hasUpdate) return;
      setAvailableUpdateTag(formatTagVersion(info.latestVersion));
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    }).catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    setPlacement((prev) =>
      isWindowsPlatform(platformInfo) && prev === "top" ? "bottom" : prev
    );
  }, [platformInfo]);

  useEffect(() => {
    let active = true;
    let rafId: number | null = null;

    const cancelPendingFrames = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const scheduleEnter = (nextAnchorX?: number) => {
      cancelPendingFrames();
      if (typeof nextAnchorX === "number" && Number.isFinite(nextAnchorX)) {
        setAnchorX(nextAnchorX);
      }
      setMotionPhase("idle");
      rafId = window.requestAnimationFrame(() => {
        if (active) setMotionPhase("open");
      });
    };

    const triggerExit = (nextAnchorX?: number) => {
      cancelPendingFrames();
      if (typeof nextAnchorX === "number" && Number.isFinite(nextAnchorX)) {
        setAnchorX(nextAnchorX);
      }
      setMotionPhase((prev) => (prev === "idle" ? "idle" : "closing"));
    };

    if (!isTauriRuntime()) {
      scheduleEnter(50);
      return () => {
        active = false;
        cancelPendingFrames();
      };
    }

    let unlisten: (() => void) | null = null;

    let receivedVisibility = false;
    subscribeEvent<PopoverVisibilityPayload | boolean>("cockpit://popover-visibility", (payload) => {
      if (!active) return;
      receivedVisibility = true;
      const open = typeof payload === "boolean" ? payload : payload.open;
      const nextAnchor = typeof payload === "boolean" ? undefined : payload.anchorX;
      const nextMode: PopoverMode | undefined =
        typeof payload === "boolean"
          ? undefined
          : payload.mode === "menu"
            ? "menu"
            : payload.mode === "hover"
              ? "hover"
              : payload.mode === "hud"
                ? "hud"
                : undefined;
      const nextPlacement =
        typeof payload === "boolean"
          ? undefined
          : payload.placement === "bottom"
            ? "bottom"
            : payload.placement === "top"
              ? "top"
              : undefined;
      if (nextMode) {
        setMode(nextMode);
      }
      if (nextPlacement) {
        setPlacement(nextPlacement);
      }
      if (open) {
        scheduleEnter(nextAnchor);
      } else {
        triggerExit(nextAnchor);
      }
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    }).catch(() => {})
      .then(() => active && !receivedVisibility ? getCurrentWindow().isVisible() : false)
      .then((shown) => {
        if (active && !receivedVisibility && shown) scheduleEnter();
      })
      .catch(() => {});

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        receivedVisibility = true;
        triggerExit();
        api.hidePopover().catch(() => {});
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      active = false;
      cancelPendingFrames();
      window.removeEventListener("keydown", onKeyDown);
      unlisten?.();
    };
  }, []);

  const useLocal = channel === "local" && Boolean(snapshot?.localShield.mihomoConnected);
  const vpsPanelOffline =
    !useLocal &&
    Boolean(snapshot?.xui.panelTransport && snapshot.xui.panelTransport !== "none") &&
    !snapshot?.xui.connected;
  const downBps = useLocal
    ? snapshot?.localShield.localDownBps ?? 0
    : snapshot?.xui.netDownBps ?? 0;
  const upBps = useLocal
    ? snapshot?.localShield.localUpBps ?? 0
    : snapshot?.xui.netUpBps ?? 0;

  const downFmt = vpsPanelOffline ? { value: "离线", unit: "" } : formatSpeed(downBps);
  const upFmt = vpsPanelOffline ? { value: "--", unit: "" } : formatSpeed(upBps);

  const chartData = useMemo(
    () =>
      (snapshot?.history ?? []).flatMap((pt) =>
        !useLocal && pt.xuiConnected === false
          ? []
          : [
              {
                ts: pt.ts,
                primary: useLocal ? pt.localDownBps : pt.vpsDownBps,
                secondary: useLocal ? pt.localUpBps : pt.vpsUpBps,
              },
            ]
      ),
    [snapshot?.history, useLocal]
  );

  const clients = snapshot?.clients ?? [];
  const primaryClient = clients[0];
  const quota = summarizeQuota(activeNode, clients, snapshot?.xui);
  const totalUsed = quota.usedBytes;
  const totalQuota = quota.totalBytes;
  const primaryPct = totalQuota > 0 ? Math.min(100, (totalUsed / totalQuota) * 100) : 0;

  const memPct =
    snapshot && snapshot.xui.memTotal > 0
      ? Math.round((snapshot.xui.memUsed / snapshot.xui.memTotal) * 100)
      : 0;

  const shield = snapshot?.localShield;
  const shieldOk = shield?.ipv6Leak === false && shield.tunEnabled === true;
  const shieldAlert = shield?.ipv6Leak === true || (shield?.ipv6Leak === false && shield.tunEnabled === false);

  const handleCopySub = async () => {
    const url = primaryClient?.subUrl || activeNode.subUrl;
    if (!url || !(await copyText(url))) return;
    flashCopied();
  };

  const originY = placement === "bottom" ? "100%" : "0%";
  const transformOrigin = `${anchorX.toFixed(1)}% ${originY}`;

  if (mode === "hover") {
    return (
      <div className="h-screen w-screen overflow-hidden rounded-[20px] bg-transparent">
        <div
          data-state={motionPhase}
          data-placement={placement}
          style={{ transformOrigin }}
          className="hover-lens-shell popover-motion h-full w-full overflow-hidden rounded-[20px]"
        >
          <TrayHoverCard activeNode={activeNode} isDemo={isDemo} snapshot={snapshot} />
        </div>
      </div>
    );
  }

  if (mode === "menu") {
    return (
      <div className="h-screen w-screen overflow-hidden rounded-[20px] bg-transparent">
        <div
          data-state={motionPhase}
          data-placement={placement}
          style={{ transformOrigin }}
          className="popover-shell popover-motion flex h-full w-full flex-col justify-between overflow-hidden rounded-[20px] p-3 text-zinc-100"
        >
          <Suspense fallback={null}>
            <TrayContextMenu
              nodes={nodes}
              activeNode={activeNode}
              isDemo={isDemo}
              theme={theme}
              supportsTrayTitle={platformInfo.supportsTrayTitle}
              snapshot={snapshot}
              settings={settings}
              availableUpdateTag={availableUpdateTag}
              onSelectNode={selectNode}
              onRefresh={refreshNow}
              onSaveSettings={saveSettings}
            />
          </Suspense>
        </div>
        <Suspense fallback={null}>
          <LiquidTooltipLayer />
        </Suspense>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden rounded-[20px] bg-transparent">
      <div
        data-state={motionPhase}
        data-placement={placement}
        style={{ transformOrigin }}
        className="popover-shell popover-motion flex h-full w-full flex-col justify-between overflow-hidden rounded-[20px] p-3.5 text-zinc-100"
      >
        {/* Top Node Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-[15px]">{activeNode.flag}</span>
              <span className="truncate text-[13px] font-semibold tracking-tight text-zinc-100">
                {activeNode.city} · {activeNode.ispTag}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-2">
              <StatusBadge
                status={snapshot?.healthStatus ?? "demo"}
                label={
                  isDemo
                    ? `演示 · ${snapshot?.healthScore ?? 98}分`
                    : `${snapshot?.healthScore ?? "--"}分`
                }
              />
              <span className="font-mono-num text-[10.5px] text-zinc-500">
                {activeNode.host}:{activeNode.vlessPort}
              </span>
            </div>
          </div>

          <button
            onClick={() => api.openMainWindow().catch(() => {})}
            title="展开完整驾驶舱"
            aria-label="展开完整驾驶舱"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/6 text-zinc-200 outline-none transition hover:border-emerald-500/40 hover:bg-emerald-500/15 hover:text-emerald-200 focus:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400/50"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Hero Live Speed + Sparkline */}
        <div className="glass-card mt-3 rounded-xl p-3">
          <div className="mb-1.5 flex items-center justify-between">
            <div className="flex items-baseline gap-3">
              <div>
                <div className="flex items-baseline gap-1 font-mono-num">
                  <span className="text-[11px] text-emerald-400">↓</span>
                  <span className="text-[22px] font-semibold leading-none tracking-tight text-zinc-50">
                    {downFmt.value}
                  </span>
                  <span className="text-[10.5px] text-zinc-400">{downFmt.unit}</span>
                </div>
              </div>
              <div className="flex items-baseline gap-1 font-mono-num">
                <span className="text-[10.5px] text-sky-400">↑</span>
                <span className="text-[14px] font-medium text-zinc-200">{upFmt.value}</span>
                <span className="text-[10px] text-zinc-500">{upFmt.unit}</span>
              </div>
            </div>

            <div className="flex rounded-lg bg-black/45 p-0.5 text-[10px]">
              <button
                onClick={() => setChannel("local")}
                className={`rounded-md px-2 py-0.5 transition ${
                  channel === "local" ? "bg-white/12 text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                本机
              </button>
              <button
                onClick={() => setChannel("vps")}
                className={`rounded-md px-2 py-0.5 transition ${
                  channel === "vps" ? "bg-white/12 text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                VPS
              </button>
            </div>
          </div>

          <SparklineChart
            data={chartData}
            height={92}
            compact
            formatValue={formatSpeedInline}
          />
        </div>

        {/* 3-Pill Telemetry Strip */}
        <div className="mt-2.5 grid grid-cols-3 gap-2">
          <div className="glass-card rounded-xl px-2.5 py-2">
            <div className="text-[10px] text-zinc-500">延迟 / 抖动</div>
            <div className="mt-0.5 font-mono-num text-[13px] font-semibold text-zinc-100">
              {snapshot?.rttMs != null ? `${Math.round(snapshot.rttMs)}ms` : "离线"}
            </div>
            <div className="truncate whitespace-nowrap font-mono-num text-[11px] tracking-tight text-zinc-400">
              ±{snapshot?.jitterMs ?? 0}ms · {snapshot?.packetLossPct ?? 0}%丢包
            </div>
          </div>

          <div className="glass-card rounded-xl px-2.5 py-2">
            <div className="text-[10px] text-zinc-500">VPS 负载</div>
            <div className="mt-0.5 font-mono-num text-[13px] font-semibold text-zinc-100">
              CPU {Math.round(snapshot?.xui.cpuPercent ?? 0)}%
            </div>
            <div className="truncate whitespace-nowrap font-mono-num text-[11px] tracking-tight text-zinc-400">
              RAM {memPct}% · {snapshot?.xui.tcpCount ?? 0}连接
            </div>
          </div>

          <div className="glass-card rounded-xl px-2.5 py-2">
            <div className="text-[10px] text-zinc-500">防泄露盾</div>
            <div className="mt-0.5 flex items-center gap-1 text-[12px] font-semibold">
              {shieldOk ? (
                <>
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="text-emerald-300">安全</span>
                </>
              ) : shieldAlert ? (
                <>
                  <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
                  <span className="text-rose-300">告警</span>
                </>
              ) : <span className="text-zinc-400">{snapshot ? "未检测" : "待机"}</span>}
            </div>
            <div className="truncate whitespace-nowrap font-mono-num text-[11px] tracking-tight text-zinc-400">
              {snapshot?.localShield.mihomoConnected
                ? `TUN ${snapshot.localShield.tunStack ?? "mixed"}`
                : "未连接"}
            </div>
          </div>
        </div>

        {/* Quota Progress */}
        <div className="glass-card mt-2.5 rounded-xl px-3 py-2.5">
          <div className="flex items-center justify-between text-[11px]">
            <span
              className="font-medium text-zinc-200"
              title={
                quota.source === "vnstat"
                  ? "3x-ui 入站无流量，已自动读取主机 vnstat 本月双向网卡流量"
                  : quota.source === "nic"
                    ? "3x-ui 入站无流量，已自动回退为主机网卡开机至今双向累计流量"
                    : undefined
              }
            >
              {quota.source === "vnstat"
                ? "整机月流量"
                : quota.source === "nic"
                  ? "网卡累计流量"
                  : quota.ownerLabel
                    ? `配额 · ${quota.ownerLabel}`
                    : "月度流量配额"}
            </span>
            <span className="font-mono-num text-zinc-400">
              {formatBytes(totalUsed)} / {formatBytes(totalQuota)}
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/8">
            <div
              className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-sky-400 transition-all duration-500"
              style={{ width: `${Math.max(2, primaryPct)}%` }}
            />
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[10px] text-zinc-500">
            <span className="font-mono-num">
              {quota.canForecast
                ? `已用 ${primaryPct.toFixed(1)}% · ${daysUntilReset(quota.resetDay)} 天后重置`
                : `开机累计 · ${primaryPct.toFixed(1)}%`}
            </span>
            {snapshot && snapshot.clients.length > 1 && (
              <span>{snapshot.clients.length} 位成员</span>
            )}
          </div>
        </div>

        {/* Footer Quick Actions */}
        <div className="mt-3 grid grid-cols-3 gap-1.5">
          <button
            onClick={runFullProbe}
            disabled={isProbing}
            title="立即执行 AI 连通性与防泄露端到端验真"
            className="lg-glass-pill flex items-center justify-center gap-1 rounded-xl py-2 text-[11px] font-medium text-zinc-200 transition disabled:opacity-50"
          >
            {isProbing ? (
              <Activity className="h-3.5 w-3.5 animate-spin text-emerald-400" />
            ) : (
              <Zap className="h-3.5 w-3.5 text-emerald-400" />
            )}
            验真测速
          </button>

          <button
            onClick={handleCopySub}
            title="复制当前节点通用订阅链接"
            className="lg-glass-pill flex items-center justify-center gap-1 rounded-xl py-2 text-[11px] font-medium text-zinc-200 transition"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5 text-sky-400" />
            )}
            {copied ? "已复制" : "复制订阅"}
          </button>

          <button
            onClick={() => api.openMainWindow().catch(() => {})}
            title="打开完整 Clearpath 驾驶舱"
            className="flex items-center justify-center gap-1 rounded-xl border border-emerald-400/30 bg-emerald-500/20 py-2 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/30"
          >
            <Sparkles className="h-3.5 w-3.5" />
            完整看板
          </button>
        </div>
      </div>
      <Suspense fallback={null}>
        <LiquidTooltipLayer />
      </Suspense>
    </div>
  );
};
