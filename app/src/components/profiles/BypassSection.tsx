import React, { useMemo, useState } from "react";
import { Plus, Router, Wifi, X } from "lucide-react";
import type { BypassEntry, CustomConfig } from "../../types/subscription";
import { bypassKey, describeBypass, mergeBypass, parseBypassInput } from "../../lib/bypass";
import { FormRow, FormSection, IconTile, Switch } from "../ui/Controls";

interface BypassSectionProps {
  config: CustomConfig;
  onChange: (partial: Partial<CustomConfig>) => void;
}

type DnsChoice = "system" | "direct" | "custom";

function dnsChoice(entry: BypassEntry, directDns: string[]): DnsChoice {
  if (entry.dns.length === 0) return "system";
  return entry.dns.join() === directDns.join() ? "direct" : "custom";
}

export const BypassSection: React.FC<BypassSectionProps> = ({ config, onChange }) => {
  const [draft, setDraft] = useState("");
  const parsed = useMemo(() => parseBypassInput(draft), [draft]);
  const valid = parsed.flatMap((r) => (r.entry ? [r.entry] : []));
  const errors = parsed.filter((r) => r.error);

  const setEntries = (bypass: BypassEntry[]) => onChange({ bypass });
  const patchEntry = (key: string, partial: Partial<BypassEntry>) =>
    setEntries(config.bypass.map((e) => (bypassKey(e) === key ? { ...e, ...partial } : e)));
  const commit = (entries: BypassEntry[]) => {
    if (entries.length === 0) return;
    setEntries(mergeBypass(config.bypass, entries));
    setDraft("");
  };

  return (
    <FormSection
      title="直连白名单"
      accessory={
        <span className="text-[11.5px] text-zinc-500">
          {config.bypass.length > 0 ? `${config.bypass.length} 条自定义` : "不经过隧道，直连本地网络"}
        </span>
      }
    >
      <FormRow
        title="局域网与内网设备"
        subtitle="私有网段、NAS 与 .local / .lan 直连"
        icon={<IconTile tone="bg-sky-500"><Router className="h-[15px] w-[15px]" /></IconTile>}
      >
        <Switch label="局域网直连" checked={config.bypassLan} onChange={(bypassLan) => onChange({ bypassLan })} />
      </FormRow>
      <FormRow
        title="公共 Wi-Fi 认证页"
        subtitle="酒店与机场登录页自动放行"
        icon={<IconTile tone="bg-amber-500"><Wifi className="h-[15px] w-[15px]" /></IconTile>}
      >
        <Switch label="认证页直连" checked={config.bypassCaptive} onChange={(bypassCaptive) => onChange({ bypassCaptive })} />
      </FormRow>

      <div className="ui-row space-y-2 px-3.5 py-2.5">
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
            placeholder="输入内网域名、网址或 IP 段（如 corp.local、10.8.0.0/16），回车添加"
            className="ui-field h-8 min-w-0 flex-1 font-mono-num text-[12px]"
          />
          <button
            type="button"
            disabled={valid.length === 0}
            onClick={() => commit(valid)}
            className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 text-[12px] font-medium text-zinc-100 disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            添加{valid.length > 1 ? ` ${valid.length}` : ""}
          </button>
        </div>
        {parsed.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {parsed.map((r, i) => (
              <span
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
                    onClick={() => commit([r.suggestion!])}
                    className="rounded-full bg-emerald-500/20 px-1.5 font-medium text-emerald-200 hover:bg-emerald-500/30"
                  >
                    改为 *.{r.suggestion.value}
                  </button>
                )}
              </span>
            ))}
          </div>
        )}
        {errors.length > 0 && valid.length > 0 && (
          <div className="text-[11px] text-zinc-500">已忽略 {errors.length} 条格式不完整的输入</div>
        )}
      </div>

      {config.bypass.map((e) => {
        const key = bypassKey(e);
        const isDomain = e.kind === "domain" || e.kind === "suffix";
        const choice = dnsChoice(e, config.directDns);
        return (
          <div key={key} className="ui-row flex min-h-[44px] items-center gap-2.5 px-3.5 py-2">
            <Switch label={`启用 ${e.value}`} checked={e.enabled} onChange={(enabled) => patchEntry(key, { enabled })} />
            <div className="min-w-0 flex-1">
              <div className="truncate font-mono-num text-[12.5px] text-zinc-100">
                {e.kind === "suffix" ? `*.${e.value}` : e.value}
              </div>
              <div className="truncate text-[11px] text-zinc-500">{describeBypass(e)}</div>
            </div>
            {isDomain && (
              <select
                aria-label={`${e.value} 解析方式`}
                value={choice}
                onChange={(ev) => {
                  const next = ev.target.value as DnsChoice;
                  patchEntry(key, { dns: next === "system" ? [] : next === "direct" ? config.directDns : ["10.0.0.53"] });
                }}
                className="ui-field h-7 w-[112px] shrink-0 text-[11.5px]"
              >
                <option value="system">本地 DNS</option>
                <option value="direct">国内 DNS</option>
                <option value="custom">指定 DNS</option>
              </select>
            )}
            {isDomain && choice === "custom" && (
              <input
                aria-label={`${e.value} 指定 DNS`}
                value={e.dns.join(", ")}
                onChange={(ev) =>
                  patchEntry(key, { dns: ev.target.value.split(/[,，\s]+/).filter(Boolean) })
                }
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
