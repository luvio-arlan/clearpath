import type React from "react";
import { useState } from "react";
import { Check, ChevronDown, Copy, Globe2, LogOut, ShieldCheck, SlidersHorizontal, Terminal, Waypoints } from "lucide-react";
import { FormRow, FormSection, IconTile, Switch } from "../ui/Controls";
import { useEngine } from "../../hooks/useEngine";
import { useTransientFlag } from "../../hooks/useTransientFlag";
import { copyText } from "../../lib/clipboard";
import { isEngineOn, terminalProxyCommand } from "../../lib/engine";
import type { EngineStatus } from "../../types/engine";
import type { AppSettings, AppSettingsPatch } from "../../types/telemetry";

const PILL =
  "lg-glass-pill inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-3 text-[12px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50";

function serviceSubtitle(s: EngineStatus, busy: boolean): string {
  if (busy) return "处理中…";
  if (s.phase === "notInstalled") return "未安装 · 首次开启代理时授权一次即可安装";
  if (s.phase === "needsUpdate") return "版本不兼容 · 需要更新后才能接管流量";
  const state = isEngineOn(s.phase)
    ? !s.tunEnabled && !s.systemProxy
      ? `仅端口 :${s.mixedPort}（未接管系统流量）`
      : "正在接管流量"
    : s.phase === "failed"
      ? "内核异常已停止"
      : "待命";
  const version = s.helperVersion ? `v${s.helperVersion}` : "已安装";
  return `${version} · ${state}${s.updateAvailable ? " · 可更新" : ""}`;
}

interface EngineServiceSectionProps {
  pro: boolean;
  os: string;
  settings: AppSettings;
  onSaveSettings: (patch: AppSettingsPatch) => Promise<void>;
}

export const EngineServiceSection: React.FC<EngineServiceSectionProps> = ({ pro, os, settings, onSaveSettings }) => {
  const { status, pending, ready, updating, unavailable, refresh, error, reinstall, uninstall, setTun, setSystemProxy } = useEngine();
  const [armed, arm] = useTransientFlag(3200, status.phase);
  const [copiedCmd, flashCopiedCmd] = useTransientFlag(1800);
  const [showAdvanced, setShowAdvanced] = useState(false);
  if (status.phase === "unsupported") return null;

  const installed = ready && !["notInstalled", "installing"].includes(status.phase);
  const busy = !ready || updating || pending !== null || status.phase === "installing";
  const outdated = status.phase === "needsUpdate" || status.updateAvailable;

  const handleCopyTerminal = async () => {
    if (await copyText(terminalProxyCommand(status.mixedPort, os))) {
      flashCopiedCmd();
    }
  };

  return (
    <FormSection
      title="澄径引擎"
      footer={
        error && (
          <span role="alert" className="text-rose-300">
            {error}
          </span>
        )
      }
    >
      <FormRow
        title="网络服务"
        subtitle={unavailable ? "无法读取网络服务状态" : serviceSubtitle(status, busy)}
        icon={
          <IconTile tone="bg-sky-500">
            <Waypoints className="h-[15px] w-[15px]" />
          </IconTile>
        }
      >
        {unavailable && (
          <button type="button" className={PILL} onClick={refresh}>
            重试
          </button>
        )}
        {outdated && (
          <button type="button" disabled={busy} onClick={() => void reinstall()} className={`${PILL} text-sky-300`}>
            更新
          </button>
        )}
        {pro && installed && (
          <button
            type="button"
            disabled={busy}
            onClick={() => (armed ? void uninstall() : arm())}
            className={`${PILL} ${armed ? "text-rose-300" : "text-zinc-200"}`}
            title="停止接管、恢复系统网络并移除网络服务"
          >
            {armed ? "确认卸载" : "卸载"}
          </button>
        )}
      </FormRow>
      <FormRow
        title="退出澄径时断开代理"
        subtitle={settings.engineStopOnQuit ? "退出后恢复系统默认线路" : "退出应用后仍保持连接"}
        icon={
          <IconTile tone="bg-zinc-500">
            <LogOut className="h-[14px] w-[14px]" />
          </IconTile>
        }
      >
        <Switch label="退出澄径时断开代理" checked={settings.engineStopOnQuit ?? false} onChange={(engineStopOnQuit) => onSaveSettings({ engineStopOnQuit })} />
      </FormRow>
      {pro && (
        <FormRow
          title="高级接管选项"
          subtitle="TUN、系统代理与终端命令"
          icon={
            <IconTile tone="bg-indigo-500">
              <SlidersHorizontal className="h-[14px] w-[14px]" />
            </IconTile>
          }
        >
          <button type="button" aria-expanded={showAdvanced} onClick={() => setShowAdvanced((v) => !v)} className={`${PILL} text-zinc-300`}>
            {showAdvanced ? "收起" : "展开"}
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showAdvanced ? "rotate-180" : ""}`} />
          </button>
        </FormRow>
      )}
      {pro && showAdvanced && (
        <>
          <FormRow
            title="TUN 虚拟网卡"
            subtitle="接管支持虚拟网卡的应用流量"
            icon={
              <IconTile tone="bg-emerald-500">
                <ShieldCheck className="h-[15px] w-[15px]" />
              </IconTile>
            }
          >
            <Switch label="TUN 虚拟网卡" disabled={busy} checked={status.tunRequested ?? status.tunEnabled} onChange={(on) => void setTun(on)} />
          </FormRow>
          <FormRow
            title="系统代理"
            subtitle={`为遵循系统设置的应用指定 127.0.0.1:${status.mixedPort}`}
            icon={
              <IconTile tone="bg-sky-500">
                <Globe2 className="h-[15px] w-[15px]" />
              </IconTile>
            }
          >
            <Switch label="系统代理" disabled={busy} checked={status.systemProxyRequested ?? status.systemProxy} onChange={(on) => void setSystemProxy(on)} />
          </FormRow>
          <FormRow
            title="终端代理环境变量"
            subtitle={`本地端口 :${status.mixedPort}（开启 TUN 时终端已自动接管）`}
            icon={
              <IconTile tone="bg-zinc-500">
                <Terminal className="h-[14px] w-[14px]" />
              </IconTile>
            }
          >
            <button type="button" onClick={() => void handleCopyTerminal()} className={`${PILL} text-zinc-200`}>
              {copiedCmd ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedCmd ? "已复制" : "复制命令"}
            </button>
          </FormRow>
        </>
      )}
    </FormSection>
  );
};
