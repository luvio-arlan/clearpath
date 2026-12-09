import React from "react";
import { LogOut, Waypoints } from "lucide-react";
import { FormRow, FormSection, IconTile, Switch } from "../ui/Controls";
import { useEngine } from "../../hooks/useEngine";
import { useTransientFlag } from "../../hooks/useTransientFlag";
import { isEngineOn } from "../../lib/engine";
import type { EngineStatus } from "../../types/engine";
import type { AppSettings, AppSettingsPatch } from "../../types/telemetry";

const PILL =
  "lg-glass-pill inline-flex h-7 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-full px-3 text-[12px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50";

function serviceSubtitle(s: EngineStatus, busy: boolean): string {
  if (busy) return "处理中…";
  if (s.phase === "notInstalled") return "未安装 · 首次开启「接管全部流量」时一次授权安装";
  if (s.phase === "needsUpdate") return "版本不兼容 · 需要更新后才能接管流量";
  const state = isEngineOn(s.phase) ? "正在接管流量" : s.phase === "failed" ? "内核异常已停止" : "待命";
  const version = s.helperVersion ? `v${s.helperVersion}` : "已安装";
  return `${version} · ${state}${s.updateAvailable ? " · 可更新" : ""}`;
}

interface EngineServiceSectionProps {
  settings: AppSettings;
  onSaveSettings: (patch: AppSettingsPatch) => Promise<void>;
}

export const EngineServiceSection: React.FC<EngineServiceSectionProps> = ({ settings, onSaveSettings }) => {
  const { status, pending, error, reinstall, uninstall } = useEngine();
  const [armed, arm] = useTransientFlag(3200, status.phase);
  if (status.phase === "unsupported") return null;

  const installed = !["notInstalled", "installing"].includes(status.phase);
  const busy = pending !== null || status.phase === "installing";
  const outdated = status.phase === "needsUpdate" || status.updateAvailable;

  return (
    <FormSection
      title="澄径引擎"
      footer={
        error ? (
          <span className="text-rose-300">{error}</span>
        ) : (
          "网络服务以系统权限运行内置 Mihomo 内核，只接受启动、停止、状态等固定指令；内核基于 GPL-3.0 开源。"
        )
      }
    >
      <FormRow
        title="网络服务"
        subtitle={serviceSubtitle(status, busy)}
        icon={<IconTile tone="bg-sky-500"><Waypoints className="h-[15px] w-[15px]" /></IconTile>}
      >
        {outdated && (
          <button type="button" disabled={busy} onClick={() => void reinstall()} className={`${PILL} text-sky-300`}>
            更新
          </button>
        )}
        {installed && (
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
        title="退出澄径时关闭 TUN"
        subtitle={settings.engineStopOnQuit ? "退出后恢复系统默认线路" : "默认保持接管：退出后流量仍由网络服务托管"}
        icon={<IconTile tone="bg-zinc-500"><LogOut className="h-[14px] w-[14px]" /></IconTile>}
      >
        <Switch
          label="退出澄径时关闭 TUN"
          checked={settings.engineStopOnQuit ?? false}
          onChange={(engineStopOnQuit) => onSaveSettings({ engineStopOnQuit })}
        />
      </FormRow>
    </FormSection>
  );
};
