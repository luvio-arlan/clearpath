import React, { useMemo, useState } from "react";
import { Building2, Plus, Router, Wifi, X } from "lucide-react";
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
      title="直连名单（TUN 下真实解析、不进隧道）"
      footer="域名条目同时写入 Fake-IP 白名单、DNS 覆写与 DIRECT 规则；网段条目额外从 TUN 路由中排除，可与公司 VPN 共存。默认用本地网络 DNS 解析，内网域名才能查到。"
    >
      <FormRow
        title="局域网与设备"
        subtitle="私有网段、CGNAT、.local / .lan 不经过 TUN"
        icon={<IconTile tone="bg-sky-500"><Router className="h-[15px] w-[15px]" /></IconTile>}
      >
        <Switch label="局域网直连" checked={config.bypassLan} onChange={(bypassLan) => onChange({ bypassLan })} />
      </FormRow>
      <FormRow
        title="公共 Wi-Fi 认证页"
        subtitle="酒店、机场 Wi-Fi 的登录页能正常弹出"
        icon={<IconTile tone="bg-amber-500"><Wifi className="h-[15px] w-[15px]" /></IconTile>}
      >
        <Switch label="认证页直连" checked={config.bypassCaptive} onChange={(bypassCaptive) => onChange({ bypassCaptive })} />
      </FormRow>

      <div className="ui-row space-y-2 px-3.5 py-3">
        <div className="flex items-start gap-2">
          <textarea
            rows={2}
            aria-label="添加直连条目"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                commit(valid);
              }
            }}
            placeholder={"粘贴网址、域名或 IP 段，可多行或逗号分隔\n例：https://oa.company.com/login、*.corp.local、10.8.0.0/16"}
            className="min-w-0 flex-1 resize-none rounded-xl border border-hairline bg-well p-2.5 font-mono-num text-[12px] text-zinc-200 outline-none focus:border-emerald-500/50"
          />
          <button
            type="button"
            disabled={valid.length === 0}
            onClick={() => commit(valid)}
            className="lg-cta inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            添加{valid.length > 1 ? ` ${valid.length} 条` : ""}
          </button>
        </div>
        {parsed.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {parsed.map((r, i) => (
              <span
                key={`${r.raw}-${i}`}
                className={`inline-flex max-w-full shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[11.5px] ${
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
          <div className="text-[11.5px] text-zinc-500">无法识别的 {errors.length} 条不会被添加</div>
        )}
      </div>

      {config.bypass.length === 0 ? (
        <FormRow
          title="还没有自定义条目"
          subtitle="添加公司内网域名、NAS 地址或公司 VPN 网段"
          icon={<IconTile tone="bg-zinc-500"><Building2 className="h-[15px] w-[15px]" /></IconTile>}
        />
      ) : (
        config.bypass.map((e) => {
          const key = bypassKey(e);
          const isDomain = e.kind === "domain" || e.kind === "suffix";
          const choice = dnsChoice(e, config.directDns);
          return (
            <div key={key} className="ui-row flex min-h-[48px] items-center gap-3 px-3.5 py-2">
              <Switch label={`启用 ${e.value}`} checked={e.enabled} onChange={(enabled) => patchEntry(key, { enabled })} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-mono-num text-[12.5px] text-zinc-100">
                  {e.kind === "suffix" ? `*.${e.value}` : e.value}
                </div>
                <div className="truncate text-[11.5px] text-zinc-500">{describeBypass(e)}</div>
              </div>
              {isDomain && (
                <select
                  aria-label={`${e.value} 解析方式`}
                  value={choice}
                  onChange={(ev) => {
                    const next = ev.target.value as DnsChoice;
                    patchEntry(key, { dns: next === "system" ? [] : next === "direct" ? config.directDns : ["10.0.0.53"] });
                  }}
                  className="ui-field w-[128px] shrink-0 text-[12px]"
                >
                  <option value="system">本地网络 DNS</option>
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
                  className="ui-field w-[140px] shrink-0 font-mono-num text-[12px]"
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
        })
      )}
    </FormSection>
  );
};
