import { CONFIG_LIMITS } from "../../lib/configLimits";
import type React from "react";
import { useMemo, useState } from "react";
import { AlertTriangle, ArrowRight, Globe2, Laptop, Link2, Plus, ShieldCheck, Sparkles, X } from "lucide-react";
import type { ProxyChain } from "../../types/subscription";
import { cleanLabel } from "../../lib/display";
import { entryHosts, RELAY_POOL, sharedEntryHost } from "../../lib/bypass";
import { FormSection, IconTile, Switch } from "../ui/Controls";
import { Select } from "../ui/Select";

export interface ChainNode {
  name: string;
  server: string;
  source?: string;
}

const hopLabel = (name: string) => (name === RELAY_POOL ? "自动择优中转" : cleanLabel(name));

interface ChainSectionProps {
  chains: ProxyChain[];
  nodes: ChainNode[];
  suggestions: ProxyChain[];
  onChange: (next: ProxyChain[]) => Promise<boolean>;
}

const sameLanding = (a: ProxyChain, b: ProxyChain) => a.landing === b.landing;

const Endpoint: React.FC<{ icon: React.ReactNode; label: string; active?: boolean }> = ({ icon, label, active }) => (
  <span
    role="img"
    title={label}
    aria-label={label}
    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-colors ${
      active ? "bg-emerald-500/15 text-emerald-300" : "bg-fill text-zinc-400"
    }`}
  >
    {icon}
  </span>
);

const Arrow: React.FC = () => <ArrowRight className="h-4 w-4 shrink-0 text-zinc-500" />;

interface HopProps {
  title: string;
  duty: string;
  value: string;
  other: string;
  nodes: ChainNode[];
  hosts: ReadonlyMap<string, string>;
  pool?: boolean;
  onChange: (v: string) => void;
}

const Hop: React.FC<HopProps> = ({ title, duty, value, other, nodes, hosts, pool, onChange }) => (
  <div className="flex min-w-0 flex-1 flex-col gap-2">
    <span className="flex items-baseline gap-1.5 whitespace-nowrap px-1">
      <span className="text-[13px] font-semibold text-zinc-200">{title}</span>
      <span className="truncate text-[12px] text-zinc-500">{duty}</span>
    </span>
    <Select
      aria-label={title}
      size="lg"
      value={value}
      placeholder={`选择${title}`}
      onChange={onChange}
      onClear={() => onChange("")}
      menuMinWidth={260}
      searchable
      options={[
        ...(pool ? [{ value: RELAY_POOL, label: "自动择优中转", hint: "断线自动切换" }] : []),
        ...nodes
          .filter((n) => n.name !== other)
          .map((n) => {
            const loop = Boolean(other && sharedEntryHost(n.name, other, hosts));
            return { value: n.name, label: cleanLabel(n.name), disabled: loop, hint: loop ? "同一入口" : n.source };
          }),
      ]}
    />
  </div>
);

export const ChainSection: React.FC<ChainSectionProps> = ({ chains, nodes, suggestions, onChange }) => {
  const [relay, setRelay] = useState("");
  const [landing, setLanding] = useState("");
  const hosts = useMemo(() => entryHosts(nodes), [nodes]);
  const available = Math.max(0, CONFIG_LIMITS.chains - chains.length);
  const full = !available && !chains.some((c) => c.landing === landing);
  const pending = useMemo(() => {
    const taken = new Set(chains.map((c) => c.landing));
    return suggestions.filter((s) => {
      if (taken.has(s.landing) || sharedEntryHost(s.relay, s.landing, hosts)) return false;
      taken.add(s.landing);
      return true;
    });
  }, [suggestions, chains, hosts]);
  const loopHost = relay && landing ? sharedEntryHost(relay, landing, hosts) : null;
  const canAdd = Boolean(relay && landing && relay !== landing && !loopHost && !full);
  const add = (items: ProxyChain[]) => onChange([...chains.filter((c) => !items.some((i) => sameLanding(c, i))), ...items]);
  const enabledCount = chains.filter((c) => c.enabled).length;

  const status = full
    ? {
        tone: "text-amber-300",
        icon: <AlertTriangle className="h-4 w-4 shrink-0" />,
        text: `已达 ${CONFIG_LIMITS.chains} 组上限，请先移除一组或更换已有落地的中转`,
      }
    : loopHost
      ? { tone: "text-amber-300", icon: <AlertTriangle className="h-4 w-4 shrink-0" />, text: `两条线路都从 ${loopHost} 进入，串联只会绕回原机` }
      : canAdd
        ? {
            tone: "text-emerald-300",
            icon: <ShieldCheck className="h-4 w-4 shrink-0" />,
            text: `网站与 AI 将看到「${cleanLabel(landing)}」的 IP${relay === RELAY_POOL ? "，中转断线自动切换" : ""}`,
          }
        : { tone: "text-zinc-400", icon: <ShieldCheck className="h-4 w-4 shrink-0 text-zinc-500" />, text: "网站与 AI 只看到落地线路的 IP" };

  return (
    <FormSection title="链式落地" accessory={enabledCount > 0 ? <span className="text-[12px] text-zinc-500">{enabledCount} 条已启用</span> : undefined}>
      <div className="ui-row flex items-end gap-3 px-4 pb-4 pt-3.5">
        <Endpoint icon={<Laptop className="h-[18px] w-[18px]" />} label="本机" />
        <span className="flex h-10 items-center">
          <Arrow />
        </span>
        <Hop title="中转" duty="负责提速" value={relay} other={landing} nodes={nodes} hosts={hosts} pool onChange={setRelay} />
        <span className="flex h-10 items-center">
          <Arrow />
        </span>
        <Hop title="落地" duty="决定出口 IP" value={landing} other={relay} nodes={nodes} hosts={hosts} onChange={setLanding} />
        <span className="flex h-10 items-center">
          <Arrow />
        </span>
        <Endpoint icon={<Globe2 className="h-[18px] w-[18px]" />} label="网站" active={canAdd} />
      </div>
      <div className="ui-row flex h-14 items-center gap-3 px-4">
        <span className={`flex min-w-0 flex-1 items-center gap-2 text-[13px] ${status.tone}`}>
          {status.icon}
          <span className="truncate">{status.text}</span>
        </span>
        <button
          type="button"
          disabled={!canAdd}
          onClick={async () => {
            if (!(await add([{ relay, landing, enabled: true }]))) return;
            setRelay((current) => (current === relay ? "" : current));
            setLanding((current) => (current === landing ? "" : current));
          }}
          className="lg-cta inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl px-4 text-[13px] font-medium disabled:opacity-40"
        >
          <Plus className="h-4 w-4" />
          串联
        </button>
      </div>

      {pending.length > 0 && available > 0 && (
        <div className="ui-row ui-row-iconed flex h-14 items-center gap-3 px-3.5">
          <IconTile tone="bg-emerald-500">
            <Sparkles className="h-[15px] w-[15px]" />
          </IconTile>
          <span className="min-w-0 flex-1 truncate text-[13px] text-zinc-100">
            发现 {pending.length} 组可串联：
            <span className="text-zinc-400">
              {pending
                .slice(0, 3)
                .map((s) => `${hopLabel(s.relay)} → ${cleanLabel(s.landing)}`)
                .join("、")}
              {pending.length > 3 ? "…" : ""}
            </span>
          </span>
          <button
            type="button"
            onClick={() => add(pending.slice(0, available))}
            className="lg-glass-pill inline-flex h-9 shrink-0 items-center whitespace-nowrap rounded-xl px-4 text-[13px] font-medium text-zinc-100"
          >
            {pending.length > available ? `串联前 ${available} 组` : "一键串联"}
          </button>
        </div>
      )}

      {chains.map((c) => {
        const missing = (c.relay !== RELAY_POOL && !hosts.has(c.relay)) || !hosts.has(c.landing);
        const looped = !missing && Boolean(sharedEntryHost(c.relay, c.landing, hosts));
        const note = missing ? "订阅里缺少这条线路，已暂停" : looped ? "同一入口服务器，会绕回原机，已跳过" : c.enabled ? "已加入「概览」线路列表" : "已停用";
        return (
          <div key={c.landing} className="ui-row ui-row-iconed flex min-h-[56px] items-center gap-3 px-3.5 py-2">
            <IconTile tone={missing || looped ? "bg-amber-500" : c.enabled ? "bg-indigo-500" : "bg-zinc-500"}>
              <Link2 className="h-[15px] w-[15px]" />
            </IconTile>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5 text-[13.5px] text-zinc-100">
                <span className="truncate">{hopLabel(c.relay)}</span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                <span className="truncate font-semibold">{cleanLabel(c.landing)}</span>
              </div>
              <div className={`mt-0.5 truncate text-[12px] ${missing || looped ? "text-amber-300" : "text-zinc-500"}`}>{note}</div>
            </div>
            <Switch
              label={`启用 ${c.relay} → ${c.landing}`}
              checked={c.enabled}
              onChange={(enabled) => onChange(chains.map((x) => (sameLanding(x, c) ? { ...x, enabled } : x)))}
            />
            <button
              type="button"
              aria-label="删除链路"
              onClick={() => onChange(chains.filter((x) => !sameLanding(x, c)))}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-hover hover:text-zinc-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </FormSection>
  );
};
