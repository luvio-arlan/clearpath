import type React from "react";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Activity, ArrowUpRight, Check, Copy, ListPlus, Route, Zap } from "lucide-react";
import { EngineToggleRow } from "../components/engine/EngineToggleRow";
import { TrafficChart } from "../components/charts/TrafficChart";
import { SegmentedControl } from "../components/ui/Controls";
import { StatusBadge } from "../components/StatusBadge";
import { useElementHeight } from "../hooks/useElementHeight";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import { useModalFocus } from "../hooks/useModalFocus";
import { useThroughput } from "../hooks/useLiveTraffic";
import { useEngine } from "../hooks/useEngine";
import { useTransientFlag } from "../hooks/useTransientFlag";
import { copyText } from "../lib/clipboard";
import { cleanLabel } from "../lib/display";
import { formatBytes } from "../lib/format";
import { describeQuota, expireLabel } from "../lib/lines";
import { summarizeQuota } from "../lib/quota";
import { api } from "../lib/tauri";
import { localTray, vpsTray } from "../lib/tray";
import type { NodeConfig, TelemetrySnapshot } from "../types/telemetry";
import { TrayDelay, TrayIdentity, TrayMetric, TraySpeed } from "./TrayHoverCard";
import { reportError } from "../lib/report";

const LinePicker = lazy(() => import("../components/engine/LinePicker").then((m) => ({ default: m.LinePicker })));

const PickerLoading: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const panelRef = useRef<HTMLDivElement>(null);
  useModalFocus({ active: true, panelRef, onEscape: onClose });
  return (
    <div ref={panelRef} role="dialog" aria-modal="true" aria-label="选择线路" className="line-sheet absolute inset-0 grid place-items-center">
      <div className="grid justify-items-center gap-3">
        <span role="status" className="text-[13px] text-zinc-300">
          正在读取线路…
        </span>
        <button type="button" className="lg-glass-pill h-8 px-4" onClick={onClose}>
          返回
        </button>
      </div>
    </div>
  );
};

const CHANNEL_OPTIONS = [
  { id: "local", label: "本机" },
  { id: "vps", label: "VPS" },
] as const;

interface HudPanelProps {
  activeNode: NodeConfig;
  isDemo: boolean;
  notice?: string | null;
  snapshot: TelemetrySnapshot | null;
  isProbing: boolean;
  onProbe: () => void;
  onRefresh?: () => Promise<void>;
}

const Quota: React.FC<{ snapshot: TelemetrySnapshot | null; node: NodeConfig | null; known?: boolean }> = ({ snapshot, node, known = true }) => {
  const shield = snapshot?.localShield;
  const sub = snapshot?.subscription;
  const local = describeQuota(sub?.userInfo ?? null, Date.now());
  const host = node && snapshot ? summarizeQuota(node, snapshot.clients, snapshot.xui) : null;
  const total = node ? host?.totalBytes : local?.total;
  const used = node ? (known ? host?.usedBytes : null) : local?.used;
  const label = node ? (host?.source === "nic" ? "网卡累计" : "本月流量") : local ? "订阅流量" : "本次流量";
  const percent = total && used != null ? Math.min(100, (100 * used) / total) : null;
  return (
    <section className="flex h-[44px] shrink-0 flex-col justify-center gap-[7px] px-1 text-[12px]">
      <div className="flex items-baseline gap-2">
        <span className="shrink-0 font-medium">{label}</span>
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-zinc-400">{!node && local?.expireDays != null && expireLabel(local.expireDays)}</span>
        <span className="shrink-0 font-mono-num text-zinc-300">
          {used != null ? formatBytes(used) : !node && shield?.mihomoConnected ? formatBytes(shield.localDownTotal + shield.localUpTotal) : "—"}
          {total ? ` / ${formatBytes(total)}` : ""}
        </span>
      </div>
      {percent != null && (
        <div className="h-[5px] overflow-hidden rounded-full bg-track">
          <div className={`h-full rounded-full ${percent >= 90 ? "bg-amber-400" : "bg-emerald-400"}`} style={{ width: `${percent}%` }} />
        </div>
      )}
    </section>
  );
};

export const HudPanel: React.FC<HudPanelProps> = ({ activeNode, isDemo, snapshot, notice, isProbing, onProbe, onRefresh }) => {
  const [channel, setChannel] = useState<"local" | "vps">("local");
  const [failed, flashFailure] = useTransientFlag(2000);
  const [copied, flashCopied] = useTransientFlag(1800, activeNode.id);
  const [chartRef, chartHeight] = useElementHeight<HTMLDivElement>(92);
  const engine = useEngine(onProbe);
  const [pickerOpen, setPickerOpen] = useState(false);
  const { mounted: pickerMounted } = useAnimatedPresence(pickerOpen, 150);
  const launcher = useRef<HTMLButtonElement | null>(null);
  const closePicker = useCallback(() => setPickerOpen(false), []);
  useLayoutEffect(() => {
    if (pickerOpen || !launcher.current) return;
    launcher.current.focus({ preventScroll: true });
    launcher.current = null;
  }, [pickerOpen]);

  const local = localTray(snapshot);
  const vps = !isDemo && channel === "vps";
  const xui = snapshot?.xui;
  const vpsInfo = vpsTray(activeNode, snapshot);
  const vpsRefreshKey = useRef<string | null>(null);
  useEffect(() => {
    if (!vps) {
      vpsRefreshKey.current = null;
      return;
    }
    if (!vpsInfo.configured || vpsInfo.connected || !onRefresh) return;
    if (vpsRefreshKey.current === activeNode.id) return;
    vpsRefreshKey.current = activeNode.id;
    void onRefresh().catch(reportError("hud.refresh"));
  }, [vps, vpsInfo.configured, vpsInfo.connected, activeNode.id, onRefresh]);
  const throughput = useThroughput(vps ? snapshot?.history : undefined, !vps && local.online, snapshot);
  const showTraffic = vps ? Boolean(vpsInfo.connected || throughput.data.length > 0) : local.online;
  const down = vps ? (vpsInfo.connected ? xui?.netDownBps : null) : throughput.tip?.down;
  const up = vps ? (vpsInfo.connected ? xui?.netUpBps : null) : throughput.tip?.up;
  const url = vps ? activeNode.subUrl : null;
  const copy = async () => {
    const ok = activeNode.hasSubscription ? await api.copyActiveSubscription(activeNode.id).catch(() => false) : url && (await copyText(url));
    if (ok) flashCopied();
    else flashFailure();
  };
  return (
    <div data-picker={pickerOpen} className="hud-stack relative flex h-full flex-col gap-[12px]">
      <div inert={pickerOpen} className="flex h-full flex-col gap-[12px]">
        <header className="flex h-[44px] shrink-0 items-center gap-2 px-1">
          {vps ? (
            <TrayIdentity
              title={cleanLabel(activeNode.city || activeNode.name)}
              subtitle={failed ? "操作未完成，请重试" : notice || cleanLabel(activeNode.ispTag) || "VPS"}
              flag={activeNode.flag}
            />
          ) : (
            <TrayIdentity title={local.title} cc={local.cc} subtitle={failed ? "操作未完成，请重试" : notice || local.subtitle} />
          )}
          {!isDemo && <SegmentedControl label="面板数据来源" size="sm" value={channel} options={CHANNEL_OPTIONS} onChange={setChannel} />}
        </header>

        {vps ? (
          <section className="glass-card flex h-[60px] shrink-0 items-center gap-2.5 rounded-2xl px-3">
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-semibold leading-[18px]">主机健康</div>
              <div className="mt-0.5 truncate text-[11.5px] leading-[16px] text-zinc-400" title={vpsInfo.subtitle}>
                {vpsInfo.subtitle}
              </div>
            </div>
            <StatusBadge status={snapshot?.healthStatus ?? "idle"} label={snapshot ? `${snapshot.healthScore} 分` : "读取中"} />
          </section>
        ) : (
          <EngineToggleRow engine={engine} verifying={isProbing && engine.status.phase === "running"} />
        )}

        <section className="glass-card flex min-h-0 flex-1 flex-col gap-[10px] rounded-2xl px-[15px] py-[12px]">
          <div className="tray-rates grid grid-cols-2 gap-[10px]">
            <TraySpeed rate={showTraffic ? down : null} />
            <TraySpeed up rate={showTraffic ? up : null} />
          </div>
          <div ref={chartRef} className="min-h-0 flex-1">
            {showTraffic ? (
              <TrafficChart data={throughput.data} spanMs={throughput.spanMs} grow={throughput.grow} height={chartHeight} />
            ) : (
              <div className="flex h-full items-center justify-center px-3 text-center text-[12px] text-zinc-400">
                {vps ? vpsInfo.emptyTrafficText : "开启代理后显示实时流量"}
              </div>
            )}
          </div>
        </section>

        <div className="grid h-[48px] shrink-0 grid-cols-3 items-center gap-2 px-1">
          <TrayDelay vps={vps} delay={vps ? (snapshot?.rttMs ?? null) : local.delay} />
          {vps ? (
            <>
              <TrayMetric label="处理器">{xui?.connected ? `${Math.round(xui.cpuPercent)}%` : "—"}</TrayMetric>
              <TrayMetric label="内存">{xui?.connected && xui.memTotal > 0 ? `${Math.round((xui.memUsed / xui.memTotal) * 100)}%` : "—"}</TrayMetric>
            </>
          ) : (
            <>
              <TrayMetric label="活动连接">{local.connections ?? "—"}</TrayMetric>
              <TrayMetric label="IPv6 泄露" color={local.ipv6 === "有泄露" ? "text-rose-400" : undefined}>
                {local.ipv6}
              </TrayMetric>
            </>
          )}
        </div>
        <Quota snapshot={snapshot} node={vps ? activeNode : null} known={vps ? vpsInfo.quotaKnown : true} />

        <footer className="tray-actions grid h-[40px] shrink-0 grid-cols-3 gap-2">
          <button type="button" className="lg-glass-pill" onClick={onProbe} disabled={isProbing} aria-label="检测网络">
            {isProbing ? <Activity className="h-4 w-4" /> : <Zap className="h-4 w-4" />}
            {isProbing ? "检测中" : "检测网络"}
          </button>
          {!vps && local.online ? (
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={pickerOpen}
              className="lg-glass-pill"
              onClick={(event) => {
                launcher.current = event.currentTarget;
                setPickerOpen(true);
              }}
            >
              <Route className="h-4 w-4" />
              切换线路
            </button>
          ) : url || (vps && activeNode.hasSubscription) ? (
            <button type="button" className="lg-glass-pill" onClick={copy}>
              {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              {copied ? "已复制" : "复制订阅"}
            </button>
          ) : (
            <button type="button" className="lg-glass-pill" onClick={() => void api.openMainTab("profiles").catch(flashFailure)}>
              <ListPlus className="h-4 w-4" />
              我的订阅
            </button>
          )}
          <button type="button" className="lg-cta" onClick={() => void api.openMainTab(vps ? "overview" : "proxy").catch(flashFailure)}>
            打开概览
            <ArrowUpRight className="h-4 w-4" />
          </button>
        </footer>
      </div>

      {pickerMounted && (
        <Suspense fallback={pickerOpen ? <PickerLoading onClose={closePicker} /> : null}>
          <LinePicker direct={engine.status.mode === "direct"} closing={!pickerOpen} onRequestClose={closePicker} />
        </Suspense>
      )}
    </div>
  );
};
