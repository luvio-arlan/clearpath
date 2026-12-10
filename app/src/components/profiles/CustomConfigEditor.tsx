import React, { useState } from "react";
import { Check, Globe2, Layers, ShieldCheck, SlidersHorizontal, Sparkles, Wifi, Zap } from "lucide-react";
import type { CustomConfig } from "../../types/subscription";
import {
  applyConfigPreset,
  COMPOSE_MODES,
  CONFIG_PRESETS,
  detectConfigPreset,
  summarizeExpertOverrides,
  type ConfigPresetId,
} from "../../lib/configPresets";
import { FormRow, FormSection, IconTile, Switch } from "../ui/Controls";
import { ExpertSettingsModal } from "./ExpertSettingsModal";

const PRESET_ICON: Record<ConfigPresetId, { tone: string; icon: React.ReactNode }> = {
  clean: { tone: "bg-emerald-500", icon: <ShieldCheck className="h-[15px] w-[15px]" /> },
  compat: { tone: "bg-sky-500", icon: <Zap className="h-[15px] w-[15px]" /> },
  lan: { tone: "bg-indigo-500", icon: <Wifi className="h-[15px] w-[15px]" /> },
};

const COMPOSE_ICON = {
  merge: <Layers className="h-[15px] w-[15px]" />,
  managed: <Sparkles className="h-[15px] w-[15px]" />,
};

const Selected: React.FC = () => (
  <span className="inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-emerald-500/15 px-2 text-[11px] font-medium text-emerald-300">
    <Check className="h-3 w-3" strokeWidth={2.5} />
    当前
  </span>
);

interface CustomConfigEditorProps {
  config: CustomConfig;
  saving: boolean;
  dirty: boolean;
  onChange: (next: CustomConfig) => void;
  onCommit: (next: CustomConfig) => void;
  onSave: () => Promise<boolean>;
  onResetDraft: () => void;
}

export const CustomConfigEditor: React.FC<CustomConfigEditorProps> = ({ config, saving, dirty, onChange, onCommit, onSave, onResetDraft }) => {
  const [expertOpen, setExpertOpen] = useState(false);
  const activePreset = detectConfigPreset(config);
  const patchLive = (partial: Partial<CustomConfig>) => onCommit({ ...config, ...partial });
  const composeMode = config.composeMode === "managed" ? "managed" : "merge";

  const guards = [
    { label: "IPv6 防泄露", on: !config.ipv6 },
    { label: config.dnsEnhancedMode === "fake-ip" ? "Fake-IP DNS" : "Redir-Host DNS", on: config.dnsEnable },
    { label: "QUIC 拦截", on: config.blockQuic },
    { label: "域名嗅探", on: config.snifferEnable },
    { label: "TCP 并发", on: config.tcpConcurrent },
    { label: `指纹 ${config.clientFingerprint}`, on: true },
  ];

  return (
    <div className="mx-auto flex max-w-[820px] flex-col gap-4 pb-4">
      <section>
        <div className="mb-1.5 flex items-end justify-between gap-3 px-3.5">
          <h2 className="text-[12px] font-semibold text-zinc-400">使用场景</h2>
          <span className="text-[11.5px] text-zinc-500">{activePreset === "custom" ? "已手动调整高级设置" : "选一个最贴近你的用法"}</span>
        </div>
        <div className="grid grid-cols-3 gap-2.5">
          {CONFIG_PRESETS.map((preset) => {
            const selected = activePreset === preset.id;
            const visual = PRESET_ICON[preset.id];
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={selected}
                onClick={() => onCommit(applyConfigPreset(config, preset.id))}
                className={`glass-card glass-card-hover flex min-w-0 flex-col gap-2.5 rounded-2xl px-3.5 py-3 text-left transition ${
                  selected ? "ring-1 ring-inset ring-emerald-500/50" : ""
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <IconTile tone={visual.tone}>{visual.icon}</IconTile>
                  {selected ? <Selected /> : <span className="shrink-0 whitespace-nowrap rounded-full bg-fill px-2 py-0.5 text-[11px] font-medium text-zinc-400">{preset.badge}</span>}
                </div>
                <div className="min-w-0">
                  <div className="truncate text-[14px] font-semibold text-zinc-100">{preset.title}</div>
                  <div className="mt-0.5 truncate text-[11.5px] text-zinc-400">适合：{preset.fits}</div>
                </div>
                <ul className="flex flex-col gap-1 border-t border-hairline pt-2">
                  {preset.effects.map((e) => (
                    <li key={e} className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-zinc-400">
                      <span className={`h-1 w-1 shrink-0 rounded-full ${selected ? "bg-emerald-400" : "bg-zinc-500"}`} />
                      <span className="truncate">{e}</span>
                    </li>
                  ))}
                </ul>
              </button>
            );
          })}
        </div>
      </section>

      <section>
        <div className="mb-1.5 flex items-end justify-between gap-3 px-3.5">
          <h2 className="text-[12px] font-semibold text-zinc-400">订阅分组怎么用</h2>
          <span className="text-[11.5px] text-zinc-500">决定「线路」里能看到哪些策略组</span>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          {COMPOSE_MODES.map((m) => {
            const selected = composeMode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                aria-pressed={selected}
                onClick={() => !selected && patchLive({ composeMode: m.id })}
                className={`glass-card glass-card-hover flex min-w-0 items-start gap-3 rounded-2xl px-3.5 py-3 text-left transition ${
                  selected ? "ring-1 ring-inset ring-emerald-500/50" : ""
                }`}
              >
                <IconTile tone={m.id === "merge" ? "bg-teal-500" : "bg-violet-500"}>{COMPOSE_ICON[m.id]}</IconTile>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13.5px] font-semibold text-zinc-100">{m.title}</span>
                    {selected ? <Selected /> : <span className="shrink-0 whitespace-nowrap text-[11px] text-zinc-500">{m.fits}</span>}
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11.5px] leading-[17px] text-zinc-400">{m.summary}</p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <FormSection title="常用偏好">
        <FormRow
          title="国内网站直连"
          subtitle={composeMode === "merge" ? "在订阅规则之后补充国内直连，避免国内网站绕路变慢" : "国内网站与私有网段不经过代理"}
          icon={<IconTile tone="bg-sky-500"><Globe2 className="h-[15px] w-[15px]" /></IconTile>}
        >
          <Switch label="国内网站直连" checked={config.cnDirect} onChange={(cnDirect) => patchLive({ cnDirect })} />
        </FormRow>
        <FormRow
          title="允许局域网设备接入"
          subtitle={`手机、平板的 Wi-Fi 代理填本机 IP 与端口 :${config.mixedPort}`}
          icon={<IconTile tone="bg-indigo-500"><Wifi className="h-[15px] w-[15px]" /></IconTile>}
        >
          <Switch label="允许局域网接入" checked={config.allowLan} onChange={(allowLan) => patchLive({ allowLan })} />
        </FormRow>
        <FormRow
          title="高级设置"
          subtitle={summarizeExpertOverrides(config)}
          icon={<IconTile tone="bg-zinc-500"><SlidersHorizontal className="h-[14px] w-[14px]" /></IconTile>}
        >
          <button
            type="button"
            onClick={() => setExpertOpen(true)}
            className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium text-zinc-200"
          >
            端口、DNS、TUN…
          </button>
        </FormRow>
      </FormSection>

      <section className="glass-card rounded-2xl px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] font-semibold text-zinc-300">防泄露守护</span>
          <span className="text-[11px] text-zinc-500">{guards.every((g) => g.on) ? "全部开启" : "部分关闭，可能暴露真实 IP"}</span>
        </div>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {guards.map((g) => (
            <span
              key={g.label}
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                g.on ? "bg-emerald-500/12 text-emerald-300" : "bg-amber-500/14 text-amber-300"
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${g.on ? "bg-emerald-400" : "bg-amber-400"}`} />
              {g.label}
            </span>
          ))}
        </div>
      </section>

      <ExpertSettingsModal
        open={expertOpen}
        config={config}
        saving={saving}
        dirty={dirty}
        onClose={() => setExpertOpen(false)}
        onChange={onChange}
        onCommit={onCommit}
        onSave={onSave}
        onResetDraft={onResetDraft}
      />
    </div>
  );
};
