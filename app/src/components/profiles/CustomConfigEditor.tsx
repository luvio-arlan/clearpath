import React, { useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Globe2,
  RotateCcw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Wifi,
  Wrench,
  Zap,
} from "lucide-react";
import type { CustomConfig } from "../../types/subscription";
import {
  applyConfigPreset,
  CONFIG_PRESETS,
  detectConfigPreset,
  summarizeExpertOverrides,
  type ConfigPresetId,
} from "../../lib/configPresets";
import {
  fixGeoipNoResolve,
  parseMultilineText,
} from "../../lib/subscription";
import { FormRow, FormSection, IconTile, SegmentedControl, Switch } from "../ui/Controls";

const PRESET_ICON: Record<ConfigPresetId, { tone: string; icon: React.ReactNode }> = {
  clean: { tone: "bg-emerald-500", icon: <ShieldCheck className="h-[15px] w-[15px]" /> },
  compat: { tone: "bg-sky-500", icon: <Zap className="h-[15px] w-[15px]" /> },
  lan: { tone: "bg-indigo-500", icon: <Wifi className="h-[15px] w-[15px]" /> },
};

interface CustomConfigEditorProps {
  config: CustomConfig;
  saving: boolean;
  dirty: boolean;
  onChange: (next: CustomConfig) => void;
  onCommit: (next: CustomConfig) => void;
  onSave: () => Promise<void>;
  onResetDraft: () => void;
}

export const CustomConfigEditor: React.FC<CustomConfigEditorProps> = ({
  config,
  saving,
  dirty,
  onChange,
  onCommit,
  onSave,
  onResetDraft,
}) => {
  const [expertOpen, setExpertOpen] = useState(false);

  const activePreset = detectConfigPreset(config);
  const geoipCheck =
    config.dnsEnable && config.dnsEnhancedMode === "fake-ip"
      ? fixGeoipNoResolve(config.customRules)
      : { rules: config.customRules, fixedCount: 0 };

  const patchDraft = (partial: Partial<CustomConfig>) => onChange({ ...config, ...partial });
  const patchLive = (partial: Partial<CustomConfig>) => onCommit({ ...config, ...partial });

  const guards = [
    { label: "IPv6 防泄露", on: !config.ipv6 },
    { label: config.dnsEnhancedMode === "fake-ip" ? "Fake-IP DNS" : "Redir-Host DNS", on: config.dnsEnable },
    { label: "QUIC 拦截", on: config.blockQuic },
    { label: "域名嗅探", on: config.snifferEnable },
    { label: "TCP 并发", on: config.tcpConcurrent },
    { label: `指纹 ${config.clientFingerprint}`, on: true },
  ];

  return (
    <div className="mx-auto max-w-[760px] space-y-4 pb-4">
      <section>
        <div className="mb-1.5 flex items-end justify-between gap-3 px-3.5">
          <h2 className="text-[12px] font-semibold text-zinc-400">运行模式</h2>
          {activePreset !== "clean" && (
            <button
              type="button"
              onClick={() => onCommit(applyConfigPreset(config, "clean"))}
              className="inline-flex items-center gap-1 text-[11.5px] font-medium text-zinc-400 transition hover:text-zinc-100"
            >
              <RotateCcw className="h-3 w-3" />
              恢复极净推荐
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {CONFIG_PRESETS.map((preset) => {
            const selected = activePreset === preset.id;
            const visual = PRESET_ICON[preset.id];
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onCommit(applyConfigPreset(config, preset.id))}
                className={`glass-card glass-card-hover flex flex-col rounded-2xl px-3.5 py-3 text-left transition ${
                  selected ? "ring-1 ring-inset ring-emerald-500/50" : ""
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <IconTile tone={visual.tone}>{visual.icon}</IconTile>
                  {selected ? (
                    <span className="inline-flex h-5 items-center gap-1 rounded-full bg-emerald-500/15 px-2 text-[11px] font-medium text-emerald-300">
                      <Check className="h-3 w-3" strokeWidth={2.5} />
                      当前
                    </span>
                  ) : (
                    <span className="rounded-full bg-fill px-2 py-0.5 text-[11px] font-medium text-zinc-400">
                      {preset.badge}
                    </span>
                  )}
                </div>
                <div className="mt-2.5 text-[13.5px] font-semibold text-zinc-100">{preset.title}</div>
                <div className="mt-0.5 line-clamp-1 text-[11.5px] text-zinc-400">{preset.subtitle}</div>
              </button>
            );
          })}
        </div>
      </section>

      <FormSection title="常用偏好">
        <FormRow
          title="订阅策略组"
          subtitle="合并保留原订阅分组；托管精简为单选"
          icon={<IconTile tone="bg-emerald-500"><Sparkles className="h-[15px] w-[15px]" /></IconTile>}
        >
          <SegmentedControl
            label="订阅策略组"
            size="sm"
            value={config.composeMode === "managed" ? "managed" : "merge"}
            options={[
              { id: "merge", label: "合并模式" },
              { id: "managed", label: "托管模式" },
            ]}
            onChange={(composeMode) => patchLive({ composeMode })}
          />
        </FormRow>
        <FormRow
          title="国内站点自动直连"
          subtitle="国内网站与私有网段不绕行代理"
          icon={<IconTile tone="bg-sky-500"><Globe2 className="h-[15px] w-[15px]" /></IconTile>}
        >
          <Switch
            label="国内自动直连"
            checked={config.cnDirect}
            onChange={(cnDirect) => patchLive({ cnDirect })}
          />
        </FormRow>
        <FormRow
          title="允许局域网设备接入"
          subtitle={`同网段手机平板可通过 :${config.mixedPort} 共享代理`}
          icon={<IconTile tone="bg-indigo-500"><Wifi className="h-[15px] w-[15px]" /></IconTile>}
        >
          <Switch
            label="允许局域网接入"
            checked={config.allowLan}
            onChange={(allowLan) => patchLive({ allowLan })}
          />
        </FormRow>
      </FormSection>

      <section className="glass-card rounded-2xl px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] font-semibold text-zinc-300">系统自动守护基线</span>
          <span className="text-[11px] text-zinc-500">已按防泄露最优自动调优</span>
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

      <FormSection title="专家选项">
        <FormRow
          title="内核微调、自定义 DNS 与分流规则"
          subtitle={summarizeExpertOverrides(config)}
          icon={<IconTile tone="bg-zinc-500"><SlidersHorizontal className="h-[14px] w-[14px]" /></IconTile>}
        >
          <button
            type="button"
            onClick={() => setExpertOpen((v) => !v)}
            className="lg-glass-pill inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 text-[12px] font-medium text-zinc-200"
          >
            {expertOpen ? "收起" : "展开"}
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expertOpen ? "rotate-180" : ""}`} />
          </button>
        </FormRow>

        {expertOpen && (
          <>
            <FormRow title="本地混合端口" subtitle="同时提供 HTTP 与 SOCKS5 代理入口">
              <input
                type="number"
                min={1}
                max={65535}
                aria-label="混合端口"
                value={config.mixedPort}
                onChange={(e) => {
                  const num = Number(e.target.value);
                  if (Number.isInteger(num) && num >= 0 && num <= 65535) {
                    patchDraft({ mixedPort: num || 7897 });
                  }
                }}
                className="ui-field w-[100px] text-right font-mono-num text-[12px]"
              />
            </FormRow>
            <FormRow title="TLS 客户端指纹">
              <SegmentedControl
                label="TLS 客户端指纹"
                size="sm"
                value={
                  config.clientFingerprint === "firefox" ||
                  config.clientFingerprint === "safari" ||
                  config.clientFingerprint === "ios" ||
                  config.clientFingerprint === "random"
                    ? config.clientFingerprint
                    : "chrome"
                }
                options={[
                  { id: "chrome", label: "Chrome" },
                  { id: "safari", label: "Safari" },
                  { id: "firefox", label: "Firefox" },
                  { id: "random", label: "随机" },
                ]}
                onChange={(clientFingerprint) => patchLive({ clientFingerprint })}
              />
            </FormRow>
            {config.tunEnable && (
              <FormRow title="TUN 协议栈">
                <SegmentedControl
                  label="TUN 协议栈"
                  size="sm"
                  value={
                    config.tunStack === "system" || config.tunStack === "gvisor"
                      ? config.tunStack
                      : "mixed"
                  }
                  options={[
                    { id: "mixed", label: "mixed" },
                    { id: "system", label: "system" },
                    { id: "gvisor", label: "gvisor" },
                  ]}
                  onChange={(tunStack) => patchLive({ tunStack })}
                />
              </FormRow>
            )}
            <FormRow title="禁用 IPv6（防泄露）" subtitle="避免直连 IPv6 绕过代理隧道">
              <Switch
                label="禁用 IPv6"
                checked={!config.ipv6}
                onChange={(disabled) => patchLive({ ipv6: !disabled })}
              />
            </FormRow>
            <FormRow title="拦截 QUIC (UDP/443)" subtitle="防止应用走 UDP 443 绕过策略或劣化延迟">
              <Switch
                label="拦截 QUIC"
                checked={config.blockQuic}
                onChange={(blockQuic) => patchLive({ blockQuic })}
              />
            </FormRow>
            <FormRow title="TCP 并发建连" subtitle="加快首包握手响应">
              <Switch
                label="TCP 并发建连"
                checked={config.tcpConcurrent}
                onChange={(tcpConcurrent) => patchLive({ tcpConcurrent })}
              />
            </FormRow>
            <FormRow title="域名嗅探 (sniffer)" subtitle="提升 TUN 模式下分流精度">
              <Switch
                label="域名嗅探"
                checked={config.snifferEnable}
                onChange={(snifferEnable) => patchLive({ snifferEnable })}
              />
            </FormRow>
            <FormRow title="进程规则识别 (find-process-mode)" subtitle="仅在自定义规则含 PROCESS-NAME 时需要">
              <Switch
                label="进程识别"
                checked={config.findProcessMode !== "off"}
                onChange={(on) => patchLive({ findProcessMode: on ? "strict" : "off" })}
              />
            </FormRow>
            <FormRow title="内置防泄露 DNS">
              <Switch
                label="启用内置 DNS"
                checked={config.dnsEnable}
                onChange={(dnsEnable) => patchLive({ dnsEnable })}
              />
            </FormRow>
            {config.dnsEnable && (
              <>
                <FormRow title="DNS 增强模式">
                  <SegmentedControl
                    label="DNS 增强模式"
                    size="sm"
                    value={config.dnsEnhancedMode === "redir-host" ? "redir-host" : "fake-ip"}
                    options={[
                      { id: "fake-ip", label: "fake-ip" },
                      { id: "redir-host", label: "redir-host" },
                    ]}
                    onChange={(dnsEnhancedMode) => patchLive({ dnsEnhancedMode })}
                  />
                </FormRow>
                <div className="ui-row grid grid-cols-2 gap-3 px-3.5 py-3">
                  <label className="block">
                    <span className="mb-1 block text-[11.5px] font-medium text-zinc-400">国内直连 DNS</span>
                    <textarea
                      rows={2}
                      value={config.directDns.join("\n")}
                      onChange={(e) => patchDraft({ directDns: parseMultilineText(e.target.value) })}
                      className="w-full rounded-lg border border-hairline bg-well p-2 font-mono-num text-[11.5px] text-zinc-200 outline-none focus:border-emerald-500/50"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11.5px] font-medium text-zinc-400">海外代理 DNS</span>
                    <textarea
                      rows={2}
                      value={config.proxyDns.join("\n")}
                      onChange={(e) => patchDraft({ proxyDns: parseMultilineText(e.target.value) })}
                      className="w-full rounded-lg border border-hairline bg-well p-2 font-mono-num text-[11.5px] text-zinc-200 outline-none focus:border-emerald-500/50"
                    />
                  </label>
                </div>
              </>
            )}

            <div className="ui-row space-y-2 px-3.5 py-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-zinc-300">自定义分流规则</span>
                {geoipCheck.fixedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => patchDraft({ customRules: geoipCheck.rules })}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-400 transition hover:bg-amber-500/25"
                  >
                    <Wrench className="h-3 w-3" />
                    补全 ,no-resolve（{geoipCheck.fixedCount}）
                  </button>
                )}
              </div>
              {geoipCheck.fixedCount > 0 && (
                <div className="flex items-center gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-[11.5px] text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  Fake-IP 模式下 GEOIP 规则须携带 ,no-resolve
                </div>
              )}
              <textarea
                rows={4}
                value={config.customRules.join("\n")}
                onChange={(e) => patchDraft({ customRules: e.target.value.split(/\r?\n/) })}
                placeholder={"DOMAIN-SUFFIX,openai.com,🚀 节点选择\nDOMAIN-SUFFIX,example.local,DIRECT"}
                className="w-full rounded-xl border border-hairline bg-well p-2.5 font-mono-num text-[11.5px] text-zinc-200 outline-none focus:border-emerald-500/50"
              />
            </div>

            <div className="ui-row space-y-1.5 px-3.5 py-3">
              <span className="block text-[12px] font-medium text-zinc-300">附加 YAML 片段（可选）</span>
              <textarea
                rows={3}
                value={config.extraYaml}
                onChange={(e) => patchDraft({ extraYaml: e.target.value })}
                placeholder={"hosts:\n  my.local: 192.168.1.10"}
                className="w-full rounded-xl border border-hairline bg-well p-2.5 font-mono-num text-[11.5px] text-zinc-200 outline-none focus:border-emerald-500/50"
              />
            </div>

            {dirty && (
              <div className="ui-row flex items-center justify-end gap-2 px-3.5 py-2.5">
                <button
                  type="button"
                  onClick={onResetDraft}
                  disabled={saving}
                  className="lg-glass-pill h-8 rounded-full px-3 text-[12px] font-medium text-zinc-300 disabled:opacity-40"
                >
                  取消修改
                </button>
                <button
                  type="button"
                  onClick={() => void onSave()}
                  disabled={saving}
                  className="lg-cta inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium disabled:opacity-40"
                >
                  <Save className="h-3.5 w-3.5" />
                  {saving ? "应用中…" : "应用更改"}
                </button>
              </div>
            )}
          </>
        )}
      </FormSection>
    </div>
  );
};
