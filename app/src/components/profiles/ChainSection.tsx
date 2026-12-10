import React, { useMemo, useState } from "react";
import { ArrowRight, Globe2, Laptop, Link2, Plus, Sparkles, X } from "lucide-react";
import type { ProxyChain } from "../../types/subscription";
import { cleanLabel } from "../../lib/display";
import { FormSection, IconTile, Switch } from "../ui/Controls";

interface ChainSectionProps {
  chains: ProxyChain[];
  nodeNames: string[];
  suggestions: ProxyChain[];
  onChange: (next: ProxyChain[]) => void;
}

const sameLanding = (a: ProxyChain, b: ProxyChain) => a.landing === b.landing;

const Hop: React.FC<{ icon: React.ReactNode; label: string; tone: string }> = ({ icon, label, tone }) => (
  <span className="flex shrink-0 flex-col items-center gap-1">
    <span className={`flex h-8 w-8 items-center justify-center rounded-full ${tone}`}>{icon}</span>
    <span className="text-[11px] text-zinc-500">{label}</span>
  </span>
);

const Arrow: React.FC = () => <ArrowRight className="mb-4 h-3.5 w-3.5 shrink-0 text-zinc-500" />;

const Picker: React.FC<{ step: string; label: string; value: string; options: string[]; onChange: (v: string) => void }> = ({ step, label, value, options, onChange }) => (
  <label className="flex min-w-0 flex-1 flex-col gap-1">
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="ui-field h-8 min-w-0 truncate text-[12px]">
      <option value="">{label}</option>
      {options.map((n) => (
        <option key={n} value={n}>{cleanLabel(n)}</option>
      ))}
    </select>
    <span className="px-1 text-[11px] text-zinc-500">{step}</span>
  </label>
);

export const ChainSection: React.FC<ChainSectionProps> = ({ chains, nodeNames, suggestions, onChange }) => {
  const [relay, setRelay] = useState("");
  const [landing, setLanding] = useState("");
  const pending = useMemo(() => suggestions.filter((s) => !chains.some((c) => sameLanding(c, s))), [suggestions, chains]);
  const canAdd = Boolean(relay && landing && relay !== landing);
  const add = (items: ProxyChain[]) => onChange([...chains.filter((c) => !items.some((i) => sameLanding(c, i))), ...items]);

  return (
    <FormSection
      title="链式落地"
      accessory={<span className="text-[11.5px] text-zinc-500">{chains.length > 0 ? `${chains.filter((c) => c.enabled).length} 条已启用` : "中转加速 + 落地出口"}</span>}
      footer="中转机负责跑得快（如 CN2 / IPLC），落地机决定 AI 与网站看到的 IP。串联后在「线路」里选择「中转 → 落地」那一条即可使用。"
    >
      <div className="ui-row flex items-end gap-2.5 px-3.5 pb-2.5 pt-3">
        <Hop icon={<Laptop className="h-4 w-4" />} label="本机" tone="bg-fill text-zinc-300" />
        <Arrow />
        <Picker step="① 中转 · 负责加速" label="选择中转线路" value={relay} options={nodeNames} onChange={setRelay} />
        <Arrow />
        <Picker step="② 落地 · 决定出口 IP" label="选择落地线路" value={landing} options={nodeNames.filter((n) => n !== relay)} onChange={setLanding} />
        <Arrow />
        <Hop icon={<Globe2 className="h-4 w-4" />} label="出口" tone={canAdd ? "bg-emerald-500/15 text-emerald-300" : "bg-fill text-zinc-500"} />
        <button
          type="button"
          disabled={!canAdd}
          onClick={() => {
            add([{ relay, landing, enabled: true }]);
            setRelay("");
            setLanding("");
          }}
          className="lg-cta mb-[18px] inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 text-[12px] font-medium disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" />
          串联
        </button>
      </div>

      {pending.length > 0 && (
        <div className="ui-row flex items-center gap-3 px-3.5 py-2.5">
          <IconTile tone="bg-emerald-500"><Sparkles className="h-[15px] w-[15px]" /></IconTile>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] text-zinc-100">发现 {pending.length} 组可串联线路</div>
            <div className="truncate text-[11.5px] text-zinc-500">{pending.map((s) => `${cleanLabel(s.relay)} → ${cleanLabel(s.landing)}`).join("、")}</div>
          </div>
          <button type="button" onClick={() => add(pending)} className="lg-glass-pill inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium text-zinc-100">
            一键串联
          </button>
        </div>
      )}

      {chains.map((c) => {
        const missing = !nodeNames.includes(c.relay) || !nodeNames.includes(c.landing);
        return (
          <div key={c.landing} className="ui-row flex min-h-[52px] items-center gap-3 px-3.5 py-2">
            <IconTile tone={missing ? "bg-zinc-500" : "bg-indigo-500"}><Link2 className="h-[15px] w-[15px]" /></IconTile>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5 text-[13px] text-zinc-100">
                <span className="truncate">{cleanLabel(c.relay)}</span>
                <ArrowRight className="h-3 w-3 shrink-0 text-zinc-500" />
                <span className="truncate font-medium">{cleanLabel(c.landing)}</span>
              </div>
              <div className={`mt-0.5 truncate text-[11.5px] ${missing ? "text-amber-300" : "text-zinc-500"}`}>
                {missing ? "当前订阅缺少对应线路，已暂停" : c.enabled ? `出口 IP 为「${cleanLabel(c.landing)}」` : "已停用"}
              </div>
            </div>
            <Switch label={`启用 ${c.relay} → ${c.landing}`} checked={c.enabled} onChange={(enabled) => onChange(chains.map((x) => (sameLanding(x, c) ? { ...x, enabled } : x)))} />
            <button
              type="button"
              aria-label="删除链路"
              onClick={() => onChange(chains.filter((x) => !sameLanding(x, c)))}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-hover hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </FormSection>
  );
};
