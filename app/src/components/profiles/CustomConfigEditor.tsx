import type React from "react";
import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Copy,
  Globe2,
  Layers,
  Network,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Wifi,
  Zap,
} from "lucide-react";
import { api, isTauriRuntime } from "../../lib/tauri";
import { copyText } from "../../lib/clipboard";
import { useTransientFlag } from "../../hooks/useTransientFlag";
import type { CustomConfig } from "../../types/subscription";
import {
  applyConfigPreset,
  COMPOSE_MODES,
  CONFIG_PRESETS,
  describeGuards,
  detectConfigPreset,
  restoreSafeMode,
  safeModeChanges,
  summarizeExpertOverrides,
  type ConfigPresetId,
} from "../../lib/configPresets";
import { FormRow, FormSection, IconTile, SegmentedControl, Switch } from "../ui/Controls";
import { ExpertSettingsModal } from "./ExpertSettingsModal";
import { GeoDataRow } from "./GeoDataRow";
import { ConfirmModal } from "../AnimatedModal";
import { reportError } from "../../lib/report";

const PRESET_VISUAL: Record<ConfigPresetId, { tone: string; icon: React.ReactNode }> = {
  clean: { tone: "bg-emerald-500", icon: <ShieldCheck className="h-[18px] w-[18px]" /> },
  compat: { tone: "bg-sky-500", icon: <Zap className="h-[18px] w-[18px]" /> },
};

const COMPOSE_VISUAL = {
  merge: { tone: "bg-teal-500", icon: <Layers className="h-[18px] w-[18px]" /> },
  managed: { tone: "bg-violet-500", icon: <Sparkles className="h-[18px] w-[18px]" /> },
};

const SAFE_VERDICT = { tone: "bg-emerald-500", title: "安心模式", note: "已配置防护与国内直连，实际效果请在「泄露检测」中核对" } as const;

const VERDICT = {
  all: { tone: "bg-emerald-500", title: "防护配置已开启", note: "已配置防护，实际效果请在「泄露检测」中核对" },
  "quic-open": { tone: "bg-sky-500", title: "防泄露开启 · QUIC 放行", note: "音视频更顺滑，少数网站可能绕开分流" },
  exposed: { tone: "bg-amber-500", title: "部分防护已关闭", note: "可能暴露真实 IP，点「一键安心」恢复" },
} as const;

interface ChoiceCardProps {
  selected: boolean;
  tone: string;
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  badge?: string;
  onSelect: () => void;
}

const ChoiceCard: React.FC<ChoiceCardProps> = ({ selected, tone, icon, title, subtitle, badge, onSelect }) => (
  <button
    type="button"
    aria-pressed={selected}
    onClick={onSelect}
    className={`glass-card glass-card-hover flex h-[76px] min-w-0 items-center gap-4 rounded-2xl px-5 text-left transition ${
      selected ? "ring-[1.5px] ring-inset ring-emerald-500/60" : ""
    }`}
  >
    <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white shadow-sm ${tone}`}>{icon}</span>
    <span className="flex min-w-0 flex-1 flex-col gap-[4px]">
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate text-[14.5px] font-semibold text-zinc-100">{title}</span>
        {badge && <span className="shrink-0 whitespace-nowrap rounded-full bg-fill px-2 py-px text-[11px] font-medium text-zinc-400">{badge}</span>}
      </span>
      <span className="truncate text-[12px] text-zinc-400" data-tip-overflow="">
        {subtitle}
      </span>
    </span>
    <span
      aria-hidden
      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full transition ${
        selected ? "bg-emerald-500 text-white" : "border-[1.5px] border-zinc-500/40"
      }`}
    >
      {selected && <Check className="h-3 w-3" strokeWidth={3} />}
    </span>
  </button>
);

const GroupTitle: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <h2 className="mb-2.5 px-4 text-[12px] font-semibold text-zinc-400">{children}</h2>
);

interface CustomConfigEditorProps {
  config: CustomConfig;
  savedConfig: CustomConfig;
  saving: boolean;
  dirty: boolean;
  onChange: (next: CustomConfig) => void;
  onCommit: (next: CustomConfig) => void;
  onSave: () => Promise<boolean>;
  onResetDraft: () => void;
  onOpenShield?: () => void;
  onToast: (msg: string) => void;
}

export const CustomConfigEditor: React.FC<CustomConfigEditorProps> = ({
  config,
  savedConfig,
  saving,
  dirty,
  onChange,
  onCommit,
  onSave,
  onResetDraft,
  onOpenShield,
  onToast,
}) => {
  const [expertOpen, setExpertOpen] = useState(false);
  const [safeOpen, setSafeOpen] = useState(false);
  const [lanIp, setLanIp] = useState<string | null>(null);
  const [copiedLan, flashCopiedLan] = useTransientFlag(1600);
  useEffect(() => {
    if (!config.allowLan) return;
    if (!isTauriRuntime()) {
      setLanIp("192.168.1.23");
      return;
    }
    let alive = true;
    void api
      .lanAddress()
      .then((ip) => alive && setLanIp(ip))
      .catch(reportError("config.lan-address"));
    return () => {
      alive = false;
    };
  }, [config.allowLan]);
  const lanEndpoint = lanIp ? `${lanIp}:${config.mixedPort}` : null;
  const activePreset = detectConfigPreset(config);
  const patchLive = (partial: Partial<CustomConfig>) => onCommit({ ...config, ...partial });
  const composeMode = config.composeMode === "managed" ? "managed" : "merge";

  const { items: guards, verdict } = describeGuards(config);
  const safeDiff = safeModeChanges(config);
  const v = safeDiff.length === 0 ? SAFE_VERDICT : VERDICT[verdict];
  const onCount = guards.filter((g) => g.on).length;

  return (
    <>
      <section className="glass-card flex flex-col gap-3.5 rounded-2xl px-4 py-4">
        <div className="flex items-center gap-3.5">
          <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white shadow-sm ${v.tone}`}>
            {verdict === "exposed" ? <AlertTriangle className="h-5 w-5" /> : <ShieldCheck className="h-5 w-5" />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[16px] font-semibold text-zinc-100">{v.title}</div>
            <div className="mt-0.5 truncate text-[12.5px] text-zinc-400">{v.note}</div>
          </div>
          {safeDiff.length > 0 && (
            <button
              type="button"
              onClick={() => setSafeOpen(true)}
              disabled={saving}
              className="lg-cta inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 text-[13px] font-medium disabled:opacity-50"
            >
              <ShieldCheck className="h-4 w-4" />
              一键安心
            </button>
          )}
          <div className="shrink-0 whitespace-nowrap font-mono-num text-[26px] font-semibold leading-none text-zinc-100">
            {onCount}
            <span className="text-[15px] font-medium text-zinc-500">/{guards.length}</span>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-x-4 gap-y-2 border-t border-hairline pt-3.5">
          {guards.map((g) => (
            <span key={g.label} className={`flex min-w-0 items-center gap-2 text-[13px] ${g.on ? "text-zinc-200" : "text-amber-300"}`}>
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${g.on ? "bg-emerald-400" : "bg-amber-400"}`} />
              <span className="truncate">{g.label}</span>
            </span>
          ))}
        </div>
      </section>

      <FormSection
        title="防泄露保护"
        accessory={
          onOpenShield && (
            <button
              type="button"
              onClick={onOpenShield}
              className="inline-flex items-center gap-1 text-[12px] font-medium text-sky-400 transition hover:opacity-80"
            >
              检测 DNS / IPv6 泄露
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          )
        }
      >
        <FormRow
          title="DNS 防泄露"
          subtitle="内核统一加密解析并接管系统 DNS，避免本地运营商 DNS 泄露"
          icon={
            <IconTile tone="bg-emerald-500">
              <Network className="h-[15px] w-[15px]" />
            </IconTile>
          }
        >
          {config.dnsEnable && (
            <SegmentedControl
              label="DNS 解析模式"
              size="sm"
              value={config.dnsEnhancedMode === "redir-host" ? "redir-host" : "fake-ip"}
              options={[
                { id: "fake-ip", label: "Fake-IP" },
                { id: "redir-host", label: "Redir-Host" },
              ]}
              onChange={(dnsEnhancedMode) => patchLive({ dnsEnhancedMode })}
            />
          )}
          <Switch label="DNS 防泄露" checked={config.dnsEnable} onChange={(dnsEnable) => patchLive({ dnsEnable })} />
        </FormRow>
        <FormRow
          title="IPv6 防泄露"
          subtitle="禁用内核与系统 IPv6 绕行，防止真实 IPv6 地址外泄"
          icon={
            <IconTile tone="bg-teal-500">
              <ShieldCheck className="h-[15px] w-[15px]" />
            </IconTile>
          }
        >
          <Switch label="IPv6 防泄露" checked={!config.ipv6} onChange={(off) => patchLive({ ipv6: !off })} />
        </FormRow>
        <FormRow
          title="拦截 QUIC (UDP/443)"
          subtitle="强制海外 HTTPS 走 TCP，防止浏览器 HTTP/3 绕开分流"
          icon={
            <IconTile tone="bg-amber-500">
              <ShieldAlert className="h-[15px] w-[15px]" />
            </IconTile>
          }
        >
          <Switch label="拦截 QUIC" checked={config.blockQuic} onChange={(blockQuic) => patchLive({ blockQuic })} />
        </FormRow>
      </FormSection>

      <section>
        <GroupTitle>使用场景</GroupTitle>
        <div className="grid grid-cols-2 gap-3.5">
          {CONFIG_PRESETS.map((preset) => (
            <ChoiceCard
              key={preset.id}
              selected={activePreset === preset.id}
              tone={PRESET_VISUAL[preset.id].tone}
              icon={PRESET_VISUAL[preset.id].icon}
              title={preset.title}
              subtitle={preset.fits}
              badge={preset.badge}
              onSelect={() => onCommit(applyConfigPreset(config, preset.id))}
            />
          ))}
        </div>
      </section>

      <section>
        <GroupTitle>订阅分组</GroupTitle>
        <div className="grid grid-cols-2 gap-3.5">
          {COMPOSE_MODES.map((m) => (
            <ChoiceCard
              key={m.id}
              selected={composeMode === m.id}
              tone={COMPOSE_VISUAL[m.id].tone}
              icon={COMPOSE_VISUAL[m.id].icon}
              title={m.title}
              subtitle={m.summary}
              onSelect={() => composeMode !== m.id && patchLive({ composeMode: m.id })}
            />
          ))}
        </div>
      </section>

      <FormSection title="常用偏好">
        <FormRow
          title="国内直连"
          subtitle="国内网站与微信等 App 不绕路"
          icon={
            <IconTile tone="bg-sky-500">
              <Globe2 className="h-[15px] w-[15px]" />
            </IconTile>
          }
        >
          <Switch label="国内直连" checked={config.cnDirect} onChange={(cnDirect) => patchLive({ cnDirect })} />
        </FormRow>
        <FormRow
          title="局域网共享"
          subtitle={
            !config.allowLan ? (
              "让手机、平板借用本机线路"
            ) : lanEndpoint ? (
              <>
                手机 Wi-Fi 代理填 <span className="font-mono-num text-zinc-200">{lanEndpoint}</span>
              </>
            ) : (
              `手机 Wi-Fi 代理填本机 IP 与端口 ${config.mixedPort}`
            )
          }
          icon={
            <IconTile tone="bg-indigo-500">
              <Wifi className="h-[15px] w-[15px]" />
            </IconTile>
          }
        >
          {config.allowLan && lanEndpoint && (
            <button
              type="button"
              onClick={() => void copyText(lanEndpoint).then((ok) => ok && flashCopiedLan())}
              className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-[12.5px] font-medium text-zinc-200"
            >
              {copiedLan ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedLan ? "已复制" : "复制地址"}
            </button>
          )}
          <Switch label="允许局域网接入" checked={config.allowLan} onChange={(allowLan) => patchLive({ allowLan })} />
        </FormRow>
        <GeoDataRow onToast={onToast} />
        <button
          type="button"
          onClick={() => setExpertOpen(true)}
          className="ui-row ui-row-iconed flex min-h-[52px] w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-hover"
        >
          <IconTile tone="bg-zinc-500">
            <SlidersHorizontal className="h-[14px] w-[14px]" />
          </IconTile>
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] text-zinc-100">高级设置</span>
            <span className="mt-0.5 block truncate font-mono-num text-[12px] text-zinc-500">{summarizeExpertOverrides(config)}</span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500" />
        </button>
      </FormSection>

      <ConfirmModal
        open={safeOpen}
        title="恢复安心模式"
        message={`将还原：${safeDiff.join("、")}。订阅、自定义规则、直连名单、中转链、端口与接管方式保持不变。`}
        confirmLabel="恢复安心模式"
        onConfirm={() => onCommit(restoreSafeMode(config))}
        onClose={() => setSafeOpen(false)}
      />

      <ExpertSettingsModal
        open={expertOpen}
        config={config}
        savedConfig={savedConfig}
        saving={saving}
        dirty={dirty}
        onClose={() => setExpertOpen(false)}
        onChange={onChange}
        onCommit={onCommit}
        onSave={onSave}
        onResetDraft={onResetDraft}
      />
    </>
  );
};
