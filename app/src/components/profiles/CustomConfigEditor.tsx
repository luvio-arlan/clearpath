import React from "react";
import {
  AlertTriangle,
  Cpu,
  Globe2,
  ListFilter,
  Network,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Wrench,
} from "lucide-react";
import type { CustomConfig } from "../../types/subscription";
import {
  DEFAULT_CUSTOM_CONFIG,
  fixGeoipNoResolve,
  parseMultilineText,
} from "../../lib/subscription";
import { FormRow, FormSection, IconTile, SegmentedControl, Switch } from "../ui/Controls";

interface CustomConfigEditorProps {
  config: CustomConfig;
  saving: boolean;
  dirty: boolean;
  onChange: (next: CustomConfig) => void;
  onSave: () => Promise<void>;
  onSaveAndCompose: () => Promise<void>;
}

export const CustomConfigEditor: React.FC<CustomConfigEditorProps> = ({
  config,
  saving,
  dirty,
  onChange,
  onSave,
  onSaveAndCompose,
}) => {
  const geoipCheck =
    config.dnsEnable && config.dnsEnhancedMode === "fake-ip"
      ? fixGeoipNoResolve(config.customRules)
      : { rules: config.customRules, fixedCount: 0 };

  const patch = (partial: Partial<CustomConfig>) => onChange({ ...config, ...partial });

  const applyRecommendedPreset = () => {
    onChange({
      ...DEFAULT_CUSTOM_CONFIG,
      customRules: config.customRules,
      extraYaml: config.extraYaml,
    });
  };

  return (
    <div className="mx-auto max-w-[780px] space-y-5 pb-4">
      <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[13.5px] font-semibold text-zinc-100">
            <Sparkles className="h-4 w-4 text-emerald-400" />
            自定义客户端覆写参数
            {dirty && (
              <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-400">
                未保存
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[11.5px] text-zinc-400">
            与任意已导入订阅合并生成标准 Clash / Mihomo 配置，仅存于本机私有目录
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={applyRecommendedPreset}
            title="恢复 Clearpath 防泄露推荐基线（TUN mixed + Fake-IP + 禁 IPv6 + 拦截 QUIC）"
            className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] font-medium text-zinc-200"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            防泄露预设
          </button>
          <button
            type="button"
            onClick={() => void onSave()}
            disabled={saving || !dirty}
            className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] font-medium text-zinc-100 disabled:opacity-40"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? "保存中..." : "仅保存"}
          </button>
          <button
            type="button"
            onClick={() => void onSaveAndCompose()}
            disabled={saving}
            className="lg-cta inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium disabled:opacity-50"
          >
            保存并合成预览
          </button>
        </div>
      </div>

      <FormSection title="核心运行参数">
        <FormRow
          title="配置合并模式"
          subtitle="合并模式保留原订阅策略组、规则集与代理集合；托管模式生成精简三组"
          icon={<IconTile tone="bg-emerald-500"><Sparkles className="h-[15px] w-[15px]" /></IconTile>}
        >
          <SegmentedControl
            label="配置合并模式"
            size="sm"
            value={config.composeMode === "managed" ? "managed" : "merge"}
            options={[
              { id: "merge", label: "合并模式" },
              { id: "managed", label: "托管模式" },
            ]}
            onChange={(composeMode) => patch({ composeMode })}
          />
        </FormRow>
        <FormRow
          title="代理模式"
          subtitle="日常推荐使用规则分流（rule）"
          icon={<IconTile tone="bg-sky-500"><Network className="h-[15px] w-[15px]" /></IconTile>}
        >
          <SegmentedControl
            label="代理模式"
            size="sm"
            value={config.mode === "global" || config.mode === "direct" ? config.mode : "rule"}
            options={[
              { id: "rule", label: "规则分流" },
              { id: "global", label: "全局代理" },
              { id: "direct", label: "全局直连" },
            ]}
            onChange={(mode) => patch({ mode })}
          />
        </FormRow>
        <FormRow
          title="混合端口 (mixed-port)"
          subtitle="同时提供 HTTP 与 SOCKS5 本地代理端口"
          icon={<IconTile tone="bg-indigo-500"><Cpu className="h-[15px] w-[15px]" /></IconTile>}
        >
          <input
            type="number"
            min={1}
            max={65535}
            aria-label="混合端口"
            value={config.mixedPort}
            onChange={(e) => {
              const num = Number(e.target.value);
              if (Number.isInteger(num) && num >= 0 && num <= 65535) {
                patch({ mixedPort: num || 7897 });
              }
            }}
            className="ui-field w-[104px] text-right font-mono-num text-[12px]"
          />
        </FormRow>
        <FormRow
          title="进程识别 (find-process-mode)"
          subtitle="开启后在活跃连接面板展示进程名，并支持 PROCESS-NAME 规则"
        >
          <Switch
            label="进程识别"
            checked={config.findProcessMode !== "off"}
            onChange={(on) => patch({ findProcessMode: on ? "strict" : "off" })}
          />
        </FormRow>
        <FormRow title="允许局域网设备接入 (allow-lan)">
          <Switch
            label="允许局域网接入"
            checked={config.allowLan}
            onChange={(allowLan) => patch({ allowLan })}
          />
        </FormRow>
        <FormRow title="禁用 IPv6（防泄露）" subtitle="写入 ipv6: false，避免直连 IPv6 绕过代理">
          <Switch
            label="禁用 IPv6"
            checked={!config.ipv6}
            onChange={(disabled) => patch({ ipv6: !disabled })}
          />
        </FormRow>
        <FormRow title="TCP 并发建连" subtitle="tcp-concurrent: true，加快首包握手">
          <Switch
            label="TCP 并发建连"
            checked={config.tcpConcurrent}
            onChange={(tcpConcurrent) => patch({ tcpConcurrent })}
          />
        </FormRow>
        <FormRow title="域名嗅探 (sniffer)" subtitle="提升 TUN 模式下分流准确性">
          <Switch
            label="域名嗅探"
            checked={config.snifferEnable}
            onChange={(snifferEnable) => patch({ snifferEnable })}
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
            onChange={(clientFingerprint) => patch({ clientFingerprint })}
          />
        </FormRow>
      </FormSection>

      <FormSection title="TUN 虚拟网卡、系统代理与 DNS">
        <FormRow
          title="启用 TUN 模式"
          subtitle="接管全局终端与应用流量（推荐）"
          icon={<IconTile tone="bg-emerald-500"><ShieldCheck className="h-[15px] w-[15px]" /></IconTile>}
        >
          <Switch
            label="启用 TUN 模式"
            checked={config.tunEnable}
            onChange={(tunEnable) => patch({ tunEnable })}
          />
        </FormRow>
        <FormRow
          title="启用操作系统代理"
          subtitle="自动配置 macOS / Windows 系统 HTTP 与 SOCKS5 代理（停止内核时自动清理）"
        >
          <Switch
            label="启用操作系统代理"
            checked={config.systemProxy}
            onChange={(systemProxy) => patch({ systemProxy })}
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
              onChange={(tunStack) => patch({ tunStack })}
            />
          </FormRow>
        )}
        <FormRow
          title="启用内置防泄露 DNS"
          icon={<IconTile tone="bg-sky-500"><Globe2 className="h-[15px] w-[15px]" /></IconTile>}
        >
          <Switch
            label="启用内置 DNS"
            checked={config.dnsEnable}
            onChange={(dnsEnable) => patch({ dnsEnable })}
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
                onChange={(dnsEnhancedMode) => patch({ dnsEnhancedMode })}
              />
            </FormRow>
            <div className="ui-row grid grid-cols-2 gap-3 px-3.5 py-3">
              <label className="block">
                <span className="mb-1 block text-[11.5px] font-medium text-zinc-400">
                  国内直连 DNS（每行一条）
                </span>
                <textarea
                  rows={3}
                  value={config.directDns.join("\n")}
                  onChange={(e) => patch({ directDns: parseMultilineText(e.target.value) })}
                  className="w-full rounded-lg border border-hairline bg-well p-2.5 font-mono-num text-[11.5px] text-zinc-200 outline-none focus:border-emerald-500/50"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-[11.5px] font-medium text-zinc-400">
                  海外代理 DNS（每行一条）
                </span>
                <textarea
                  rows={3}
                  value={config.proxyDns.join("\n")}
                  onChange={(e) => patch({ proxyDns: parseMultilineText(e.target.value) })}
                  className="w-full rounded-lg border border-hairline bg-well p-2.5 font-mono-num text-[11.5px] text-zinc-200 outline-none focus:border-emerald-500/50"
                />
              </label>
            </div>
          </>
        )}
      </FormSection>

      <FormSection
        title="自定义分流规则与高级 YAML"
        footer="自定义规则将优先于默认直连/兜底规则生效；Fake-IP 模式下 GEOIP 规则须携带 ,no-resolve。"
      >
        <FormRow
          title="拦截 QUIC (UDP/443)"
          subtitle="防止部分应用走 UDP 443 绕过策略或劣化延迟"
          icon={<IconTile tone="bg-amber-500"><ListFilter className="h-[15px] w-[15px]" /></IconTile>}
        >
          <Switch
            label="拦截 QUIC"
            checked={config.blockQuic}
            onChange={(blockQuic) => patch({ blockQuic })}
          />
        </FormRow>
        <FormRow title="国内站点与局域网自动直连" subtitle="自动附加 GEOSITE,CN 与 GEOIP,CN,DIRECT,no-resolve">
          <Switch
            label="国内自动直连"
            checked={config.cnDirect}
            onChange={(cnDirect) => patch({ cnDirect })}
          />
        </FormRow>
        <div className="ui-row space-y-2.5 px-3.5 py-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-zinc-300">
              自定义分流规则（每行一条 Clash / Mihomo 规则）
            </span>
            {geoipCheck.fixedCount > 0 && (
              <button
                type="button"
                onClick={() => patch({ customRules: geoipCheck.rules })}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-400 transition hover:bg-amber-500/25"
              >
                <Wrench className="h-3 w-3" />
                一键补全 ,no-resolve（{geoipCheck.fixedCount}）
              </button>
            )}
          </div>
          {geoipCheck.fixedCount > 0 && (
            <div className="flex items-center gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              检测到 {geoipCheck.fixedCount} 条 GEOIP 规则在 Fake-IP 模式下缺少 ,no-resolve，建议一键补全以防 DNS 泄露。
            </div>
          )}
          <textarea
            rows={5}
            value={config.customRules.join("\n")}
            onChange={(e) => patch({ customRules: e.target.value.split(/\r?\n/) })}
            placeholder={"DOMAIN-SUFFIX,openai.com,🚀 节点选择\nDOMAIN-SUFFIX,github.com,🚀 节点选择\nDOMAIN-SUFFIX,example.local,DIRECT"}
            className="w-full rounded-xl border border-hairline bg-well p-3 font-mono-num text-[11.5px] text-zinc-200 outline-none focus:border-emerald-500/50"
          />
        </div>
        <div className="ui-row space-y-1.5 px-3.5 py-3">
          <span className="block text-[12px] font-medium text-zinc-300">
            附加自定义 YAML 片段（可选，空格缩进）
          </span>
          <textarea
            rows={4}
            value={config.extraYaml}
            onChange={(e) => patch({ extraYaml: e.target.value })}
            placeholder={"# 例如追加自定义 hosts 或覆盖其他字段\nhosts:\n  my.local: 192.168.1.10"}
            className="w-full rounded-xl border border-hairline bg-well p-3 font-mono-num text-[11.5px] text-zinc-200 outline-none focus:border-emerald-500/50"
          />
        </div>
      </FormSection>
    </div>
  );
};
