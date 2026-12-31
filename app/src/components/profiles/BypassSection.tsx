import { isImeKey } from "../../lib/shortcuts";
import type React from "react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Plus, Router, Wifi, X } from "lucide-react";
import type { BypassEntry, CustomConfig } from "../../types/subscription";
import { bypassKey, describeBypass, mergeBypass, parseBypassInput, parseEntryDns } from "../../lib/bypass";
import { FormSection, IconTile, Switch } from "../ui/Controls";
import { CONFIG_LIMITS } from "../../lib/configLimits";
import { Select } from "../ui/Select";

interface BypassSectionProps {
  config: CustomConfig;
  onChange: (partial: Partial<CustomConfig>) => Promise<boolean>;
  onToast?: (msg: string) => void;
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

interface EntryDnsProps {
  entry: BypassEntry;
  direct: string[];
  onSave: (dns: string[]) => Promise<boolean>;
}

const EntryDns: React.FC<EntryDnsProps> = ({ entry, direct, onSave }) => {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const focusRequested = useRef(false);
  const choice = dnsChoice(entry, direct);
  const custom = draft !== null || choice === "custom";
  const { dns, error } = parseEntryDns(draft ?? "");
  const tooMany = direct.length > CONFIG_LIMITS.entryDns;
  useLayoutEffect(() => {
    if (custom && focusRequested.current) {
      focusRequested.current = false;
      input.current?.focus();
      input.current?.select();
    }
  }, [custom]);

  const save = async (next: string[]) => {
    if (saving) return;
    if (entry.dns.join(",") === next.join(",")) {
      setDraft(null);
      return;
    }
    setSaving(true);
    try {
      if (await onSave(next)) setDraft(null);
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <Select<DnsChoice>
        aria-label={`${entry.value} 解析方式`}
        size="sm"
        className="w-[112px] shrink-0"
        menuMinWidth={tooMany ? 220 : 140}
        value={custom ? "custom" : choice}
        disabled={saving}
        onChange={(next) => {
          if (next === "custom") {
            focusRequested.current = true;
            setDraft(entry.dns.join(", "));
          } else void save(next === "system" ? [] : direct);
        }}
        options={
          tooMany ? DNS_CHOICES.map((o) => (o.value === "direct" ? { ...o, disabled: true, hint: `超过 ${CONFIG_LIMITS.entryDns} 个` } : o)) : DNS_CHOICES
        }
      />
      {custom && (
        <div className="w-[156px] shrink-0">
          <input
            ref={input}
            aria-label={`${entry.value} 指定 DNS`}
            aria-invalid={!!error}
            aria-describedby={draft !== null ? hintId : undefined}
            placeholder="输入 DNS，逗号分隔"
            value={draft ?? entry.dns.join(", ")}
            readOnly={saving}
            spellCheck={false}
            autoComplete="off"
            onChange={(ev) => setDraft(ev.target.value)}
            onBlur={(ev) => {
              if (draft === null || saving || error) return;
              if (!dns.length) setDraft(null);
              else if (!ev.relatedTarget?.closest("button")) void save(dns);
            }}
            onKeyDown={(ev) => {
              if (isImeKey(ev.nativeEvent)) return;
              if (ev.key === "Escape") {
                ev.preventDefault();
                ev.stopPropagation();
                setDraft(null);
              } else if (ev.key === "Enter") {
                ev.preventDefault();
                if (!error) ev.currentTarget.blur();
              }
            }}
            className="ui-field h-7 w-full font-mono-num text-[11.5px] aria-invalid:border-rose-500/60"
          />
          {draft !== null && (
            <div id={hintId} role={error ? "alert" : undefined} className={`mt-1 text-[11px] ${error ? "text-[var(--state-error)]" : "text-zinc-500"}`}>
              {error ?? (saving ? "正在保存…" : "回车保存 · Esc 取消")}
            </div>
          )}
        </div>
      )}
    </>
  );
};

export const BypassSection: React.FC<BypassSectionProps> = ({ config, onChange, onToast }) => {
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const parsed = useMemo(() => parseBypassInput(draft), [draft]);
  const valid = parsed.flatMap((r) => (r.entry ? [r.entry] : []));
  const errors = parsed.filter((r) => r.error);
  const preview = parsed.slice(0, 20);

  const setEntries = (bypass: BypassEntry[]) => onChange({ bypass });
  const patchEntry = (key: string, partial: Partial<BypassEntry>) => setEntries(config.bypass.map((e) => (bypassKey(e) === key ? { ...e, ...partial } : e)));
  const commit = async (entries: BypassEntry[], suggestedIndex?: number) => {
    if (!entries.length || adding) return;
    const merged = mergeBypass(config.bypass, entries);
    if (merged.length === config.bypass.length) return onToast?.("条目已在直连白名单中");
    setAdding(true);
    try {
      if (!(await setEntries(merged))) return;
      const retained = suggestedIndex === undefined ? errors : parsed.filter((_, i) => i !== suggestedIndex);
      setDraft((current) => (current === draft ? retained.map((r) => r.raw).join(" ") : current));
    } finally {
      setAdding(false);
    }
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
              if (e.key === "Enter" && !isImeKey(e.nativeEvent)) {
                e.preventDefault();
                commit(valid);
              }
            }}
            placeholder="内网域名或 IP 段，如 corp.local、10.8.0.0/16"
            className="ui-field !h-9 min-w-0 flex-1 font-mono-num text-[13px]"
          />
          <button
            type="button"
            disabled={!valid.length || adding}
            onClick={() => commit(valid)}
            className="lg-glass-pill inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl px-4 text-[13px] font-medium text-zinc-100 disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            添加{valid.length > 1 ? ` ${valid.length}` : ""}
          </button>
        </div>
        {parsed.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {preview.map((r, i) => (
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
                    onClick={() => r.suggestion && commit([r.suggestion], i)}
                    className="rounded-full bg-emerald-500/20 px-1.5 font-medium text-emerald-200 hover:bg-emerald-500/30"
                  >
                    改为 *.{r.suggestion.value}
                  </button>
                )}
              </span>
            ))}
            {parsed.length > preview.length && (
              <span className="self-center text-[11.5px] text-zinc-400">另有 {parsed.length - preview.length} 条，将一并校验</span>
            )}
          </div>
        )}
        {errors.length > 0 && valid.length > 0 && <div className="text-[11px] text-zinc-500">{errors.length} 条格式不完整，添加后会保留以便修改</div>}
      </div>

      {config.bypass.map((e) => {
        const key = bypassKey(e);
        const isDomain = e.kind === "domain" || e.kind === "suffix";
        return (
          <div key={key} className="ui-row flex min-h-[44px] items-center gap-2.5 px-3.5 py-2">
            <Switch label={`启用 ${e.value}`} checked={e.enabled} onChange={(enabled) => patchEntry(key, { enabled })} />
            <div className="min-w-0 flex-1">
              <div className="truncate font-mono-num text-[13px] text-zinc-100">{e.kind === "suffix" ? `*.${e.value}` : e.value}</div>
              <div className="truncate text-[12px] text-zinc-500">{describeBypass(e)}</div>
            </div>
            {isDomain && <EntryDns entry={e} direct={config.directDns} onSave={(dns) => patchEntry(key, { dns })} />}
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
