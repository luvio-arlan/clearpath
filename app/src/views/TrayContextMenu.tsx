import type React from "react";
import { useMemo, useState } from "react";
import { Check, Copy, Gauge, ListFilter, Moon, Power, RefreshCw, Settings, ShieldCheck, Sun, Wifi } from "lucide-react";
import { Select } from "../components/ui/Select";
import { IconButton, RegionMark } from "../components/ui/Primitives";
import { SegmentedControl } from "../components/ui/Controls";
import { useTransientFlag } from "../hooks/useTransientFlag";
import { copyText } from "../lib/clipboard";
import { cleanLabel } from "../lib/display";
import { buildNodeSwitchLabelMap, formatNodeSwitchLabel } from "../lib/format";
import { api } from "../lib/tauri";
import { localTray, TRAY_OPTIONS } from "../lib/tray";
import type { ThemeId } from "../lib/theme";
import type { AppSettings, AppSettingsPatch, NodeConfig, TelemetrySnapshot } from "../types/telemetry";
import { TrayDelay, TrayIdentity, TraySpeed } from "./TrayHoverCard";
import pkg from "../../package.json";

interface TrayContextMenuProps {
  nodes: NodeConfig[];
  activeNode: NodeConfig;
  isDemo: boolean;
  theme: ThemeId;
  notice?: string | null;
  supportsTrayTitle?: boolean;
  snapshot: TelemetrySnapshot | null;
  settings: AppSettings | null;
  availableUpdateTag?: string | null;
  onSelectNode: (id: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  onSaveSettings: (patch: AppSettingsPatch) => Promise<void>;
}

const JUMP_ITEMS = [
  { tab: "proxy", label: "概览", icon: Gauge },
  { tab: "profiles", label: "订阅", icon: ListFilter },
  { tab: "wifi", label: "Wi-Fi", icon: Wifi },
  { tab: "shield", label: "防泄露", icon: ShieldCheck },
] as const;

const THEME_OPTIONS = [
  {
    id: "titanium",
    label: (
      <span className="inline-flex items-center gap-1">
        <Sun className="h-3 w-3" />
        简洁白
      </span>
    ),
  },
  {
    id: "obsidian",
    label: (
      <span className="inline-flex items-center gap-1">
        <Moon className="h-3 w-3" />
        曜石黑
      </span>
    ),
  },
] as const;

export const TrayContextMenu: React.FC<TrayContextMenuProps> = ({
  nodes,
  activeNode,
  isDemo,
  theme,
  notice,
  supportsTrayTitle = true,
  snapshot,
  settings,
  availableUpdateTag,
  onSelectNode,
  onRefresh,
  onSaveSettings,
}) => {
  const nodeOptions = useMemo(() => {
    const labels = buildNodeSwitchLabelMap(nodes);
    return nodes.map((n) => ({
      value: n.id,
      label: cleanLabel(formatNodeSwitchLabel(n, labels)),
      leading: <RegionMark flag={n.flag} />,
    }));
  }, [nodes]);
  const [copied, flashCopied] = useTransientFlag(1500, activeNode.id);
  const [refreshed, flashRefreshed] = useTransientFlag(1200);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, flashFailed] = useTransientFlag(2500);
  const local = localTray(snapshot);
  const [selecting, setSelecting] = useState(false);
  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
      flashRefreshed();
    } catch {
      flashFailed();
    } finally {
      setRefreshing(false);
    }
  };
  const switchNode = async (id: string) => {
    if (selecting) return;
    setSelecting(true);
    try {
      await onSelectNode(id);
    } catch {
      flashFailed();
    } finally {
      setSelecting(false);
    }
  };
  const copyAddress = async () => {
    if (await copyText(`${activeNode.host}:${activeNode.vlessPort}`)) flashCopied();
    else flashFailed();
  };

  return (
    <div className="flex h-full flex-col gap-[12px]">
      <header className="flex h-[48px] shrink-0 items-center gap-3">
        <TrayIdentity cc={local.cc} title={local.title} subtitle={failed ? "操作未完成，请重试" : notice || `${local.badge.label} · ${local.subtitle}`} />
        <IconButton
          label="刷新数据"
          disabled={refreshing}
          busy={refreshing}
          onClick={handleRefresh}
          icon={refreshed ? <Check className="h-4 w-4 text-emerald-400" /> : <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />}
        />
      </header>

      {isDemo || !nodes.length ? (
        <div className="grid h-[44px] shrink-0 grid-cols-3 items-center gap-3 px-1">
          <TraySpeed rate={local.down} />
          <TraySpeed up rate={local.up} />
          <TrayDelay delay={local.delay} />
        </div>
      ) : (
        <div className="tray-node flex h-[44px] shrink-0 items-center gap-3">
          {nodes.length > 1 ? (
            <Select
              aria-label="切换 VPS"
              prefix="VPS"
              className="flex-1"
              value={activeNode.id}
              options={nodeOptions}
              disabled={selecting}
              onChange={(id) => void switchNode(id)}
              menuMinWidth={300}
            />
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-2.5 px-1">
              <span className="text-[12px] text-zinc-500">VPS</span>
              <RegionMark flag={activeNode.flag} />
              <span className="truncate text-[13px] font-medium" data-tip-overflow="">
                {cleanLabel(activeNode.name || activeNode.city)}
              </span>
            </div>
          )}
          <button
            type="button"
            aria-label="复制 VPS 地址"
            disabled={selecting}
            onClick={copyAddress}
            className="lg-glass-pill inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-3 text-[12px] font-medium disabled:opacity-50"
          >
            {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
            {copied ? "已复制" : "复制地址"}
          </button>
        </div>
      )}

      <nav className="tray-actions grid h-[44px] shrink-0 grid-cols-4 gap-[8px]" aria-label="快速打开">
        {JUMP_ITEMS.map(({ tab, label, icon: Icon }) => (
          <button key={tab} type="button" onClick={() => void api.openMainTab(tab).catch(flashFailed)} className="lg-glass-pill">
            <Icon className="h-4 w-4 shrink-0 text-emerald-400" />
            {label}
          </button>
        ))}
      </nav>

      <section className="tray-preferences glass-card shrink-0 rounded-2xl" style={{ height: supportsTrayTitle ? 100 : 56 }}>
        {supportsTrayTitle && (
          <div>
            状态栏
            <SegmentedControl
              label="状态栏显示"
              size="sm"
              value={settings?.trayDisplay ?? "speed-rtt"}
              options={TRAY_OPTIONS}
              onChange={(trayDisplay) => void onSaveSettings({ trayDisplay }).catch(flashFailed)}
            />
          </div>
        )}
        <div>
          外观
          <SegmentedControl
            label="外观"
            size="sm"
            value={theme}
            options={THEME_OPTIONS}
            onChange={(next) => void onSaveSettings({ theme: next }).catch(flashFailed)}
          />
        </div>
      </section>

      <footer className="flex h-[34px] shrink-0 items-center gap-3 text-[12px]">
        <button
          type="button"
          onClick={() => void api.openMainTab("settings").catch(flashFailed)}
          className="flex h-full min-w-0 items-center gap-1.5 rounded-lg px-2 hover:bg-hover"
        >
          <Settings className="h-4 w-4 shrink-0" />
          <span className="truncate">{availableUpdateTag ? `设置 · 可更新至 ${availableUpdateTag}` : "设置"}</span>
        </button>
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-zinc-500">v{pkg.version}</span>
        <button
          type="button"
          onClick={() => void api.quitApp().catch(flashFailed)}
          className="flex h-full shrink-0 items-center gap-1.5 rounded-lg px-2 text-zinc-400 hover:bg-rose-500/15 hover:text-rose-300"
        >
          <Power className="h-4 w-4" />
          退出澄径
        </button>
      </footer>
    </div>
  );
};
