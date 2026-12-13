import type React from "react";
import { useMemo, useState } from "react";
import { Plus, Router, Wifi, X } from "lucide-react";
import type { BypassEntry, CustomConfig } from "../../types/subscription";
import { bypassKey, describeBypass, mergeBypass, parseBypassInput } from "../../lib/bypass";
import { FormSection, IconTile, Switch } from "../ui/Controls";
import { Select } from "../ui/Select";

interface BypassSectionProps {
  config: CustomConfig;
  onChange: (partial: Partial<CustomConfig>) => void;
}

type DnsChoice = "system" | "direct" | "custom";
const DNS_CHOICES: ReadonlyArray<{ value: DnsChoice; label: string }> = [
  { value: "system", label: "本地 DNS" },
  { value: "direct", label: "国内 DNS" },
  { value: "custom", label: "指定 DNS" },
];

interface BuiltinToggleProps {
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  checked: boolean;
  onChange: (next: boolean) => void;
  divided?: boolean;
}

const BuiltinToggle: React.FC<BuiltinToggleProps> = ({ title, subtitle, icon, checked, onChange, divided }) => (
  <div className={`flex h-[60px] min-w-0 items-center gap-3 px-3.5 ${divided ? "border-l-[0.5px] border-hairline" : ""}`}>
    {icon}
    <div className="min-w-0 flex-1">
      <div className="truncate text-[13.5px] text-zinc-100">{title}</div>
      <div className="mt-0.5 truncate text-[12px] text-zinc-500">{subtitle}</div>
    </div>
    <Switch label={`${title}直连`} checked={checked} onChange={onChange} />
  </div>
);

function dnsChoice(entry: BypassEntry, directDns: string[]): DnsChoice {
  if (entry.dns.length === 0) return "system";
  return entry.dns.join() === directDns.join() ? "direct" : "custom";
}

export const BypassSection: React.FC<BypassSectionProps> = ({ config, onChange }) => {
  const [draft, setDraft] = useState("");
  const [dnsDrafts, setDnsDrafts] = useState<Record<string, string>>({});
  const parsed = useMemo(() => parseBypassInput(draft), [draft]);
  const valid = parsed.flatMap((r) => (r.entry ? [r.entry] : []));
  const errors = parsed.filter((r) => r.error);

  const setEntries = (bypass: BypassEntry[]) => onChange({ bypass });
  const patchEntry = (key: string, partial: Partial<BypassEntry>) => setEntries(config.bypass.map((e) => (bypassKey(e) === key ? { ...e, ...partial } : e)));
  const commitDns = (key: string, raw: string) => {
    const next = raw.split(/[,，\s]+/).filter(Boolean);
    setDnsDrafts((prev) => {
      const rest = { ...prev };
      delete rest[key];
      return rest;
    });
    const current = config.bypass.find((e) => bypassKey(e) === key);
    if (current && current.dns.join(",") !== next.join(",")) {
      patchEntry(key, { dns: next });
    }
  };
  const commit = (entries: BypassEntry[]) => {
    if (entries.length === 0) return;
    setEntries(mergeBypass(config.bypass, entries));
    setDraft("");
  };

  return (
    <FormSection
      title="直连与 TUN 绕过白名单"
      accessory={<span className="text-[12px] text-zinc-500">{config.bypass.length > 0 ? `${config.bypass.length} 条自定义` : "免代理 + 免 Fake-IP"}</span>}
      footer="适合公司内网 IP 段与域名：同时跳过 Fake-IP、绕过 TUN 网卡并强制直连，可为公司域名指定内网 DNS。"
    >
      <div className="ui-row grid grid-cols-2">
        <BuiltinToggle
          title="局域网设备"
          subtitle="路由器、NAS、打印机"
          icon={
            <IconTile tone="bg-sky-500">
              <Router className="h-[15px] w-[15px]" />
            </IconTile>
          }
          checked={config.bypassLan}
          onChange={(bypassLan) => onChange({ bypassLan })}
        />
        <BuiltinToggle
          title="Wi-Fi 认证页"
          subtitle="酒店、机场登录页"
          icon={
            <IconTile tone="bg-amber-500">
              <Wifi className="h-[15px] w-[15px]" />
            </IconTile>
          }
          checked={config.bypassCaptive}
          onChange={(bypassCaptive) => onChange({ bypassCaptive })}
          divided
        />
      </div>

      <div className="ui-row space-y-2 px-3.5 py-3">
        <div className="flex items-center gap-2">
          <input
            type="text"
            aria-label="添加直连条目"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                commit(valid);
              }
            }}
            placeholder="内网域名或 IP 段，如 corp.local、10.8.0.0/16"
            className="ui-field !h-9 min-w-0 flex-1 font-mono-num text-[13px]"
          />
          <button
            type="button"
            disabled={valid.length === 0}
            onClick={() => commit(valid)}
            className="lg-glass-pill inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl px-4 text-[13px] font-medium text-zinc-100 disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            添加{valid.length > 1 ? ` ${valid.length}` : ""}
          </button>
        </div>
        {parsed.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {parsed.map((r, i) => (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: 按位置渲染（时间槽、日志行、可重复的输入），位置就是身份
                key={`${r.raw}-${i}`}
                className={`inline-flex max-w-full shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] ${
                  r.entry ? "bg-emerald-500/12 text-emerald-300" : "bg-rose-500/12 text-rose-300"
                }`}
              >
                <span className="truncate font-mono-num">{r.entry ? r.entry.value : r.raw}</span>
                <span className="text-zinc-400">{r.entry ? describeBypass(r.entry) : r.error}</span>
                {r.suggestion && (
                  <button
                    type="button"
                    onClick={() => r.suggestion && commit([r.suggestion])}
                    className="rounded-full bg-emerald-500/20 px-1.5 font-medium text-emerald-200 hover:bg-emerald-500/30"
                  >
                    改为 *.{r.suggestion.value}
                  </button>
                )}
              </span>
            ))}
          </div>
        )}
        {errors.length > 0 && valid.length > 0 && <div className="text-[11px] text-zinc-500">已忽略 {errors.length} 条格式不完整的输入</div>}
      </div>

      {config.bypass.map((e) => {
        const key = bypassKey(e);
        const isDomain = e.kind === "domain" || e.kind === "suffix";
        const choice = dnsChoice(e, config.directDns);
        return (
          <div key={key} className="ui-row flex min-h-[44px] items-center gap-2.5 px-3.5 py-2">
            <Switch label={`启用 ${e.value}`} checked={e.enabled} onChange={(enabled) => patchEntry(key, { enabled })} />
            <div className="min-w-0 flex-1">
              <div className="truncate font-mono-num text-[13px] text-zinc-100">{e.kind === "suffix" ? `*.${e.value}` : e.value}</div>
              <div className="truncate text-[12px] text-zinc-500">{describeBypass(e)}</div>
            </div>
            {isDomain && (
              <Select<DnsChoice>
                aria-label={`${e.value} 解析方式`}
                size="sm"
                className="w-[112px] shrink-0"
                menuMinWidth={140}
                value={key in dnsDrafts ? "custom" : choice}
                onChange={(next) => {
                  setDnsDrafts((prev) => {
                    const rest = { ...prev };
                    delete rest[key];
                    return rest;
                  });
                  patchEntry(key, { dns: next === "system" ? [] : next === "direct" ? config.directDns : ["10.0.0.53"] });
                }}
                options={DNS_CHOICES}
              />
            )}
            {isDomain && (key in dnsDrafts || choice === "custom") && (
              <input
                aria-label={`${e.value} 指定 DNS`}
                value={key in dnsDrafts ? dnsDrafts[key] : e.dns.join(", ")}
                onChange={(ev) => setDnsDrafts((prev) => ({ ...prev, [key]: ev.target.value }))}
                onBlur={(ev) => commitDns(key, ev.target.value)}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter" && !ev.nativeEvent.isComposing) {
                    ev.preventDefault();
                    commitDns(key, ev.currentTarget.value);
                  }
                }}
                className="ui-field h-7 w-[124px] shrink-0 font-mono-num text-[11.5px]"
              />
            )}
            <button
              type="button"
              aria-label={`删除 ${e.value}`}
              onClick={() => setEntries(config.bypass.filter((x) => bypassKey(x) !== key))}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-fill hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </FormSection>
  );
};
