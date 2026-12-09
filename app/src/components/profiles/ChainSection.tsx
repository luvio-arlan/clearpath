import React, { useMemo, useState } from "react";
import { Link2, Plus, Sparkles, X } from "lucide-react";
import type { ProxyChain } from "../../types/subscription";
import { FormRow, FormSection, IconTile, Switch } from "../ui/Controls";

interface ChainSectionProps {
  chains: ProxyChain[];
  nodeNames: string[];
  suggestions: ProxyChain[];
  onChange: (next: ProxyChain[]) => void;
}

const sameLanding = (a: ProxyChain, b: ProxyChain) => a.landing === b.landing;

export const ChainSection: React.FC<ChainSectionProps> = ({ chains, nodeNames, suggestions, onChange }) => {
  const [relay, setRelay] = useState("");
  const [landing, setLanding] = useState("");
  const pending = useMemo(
    () => suggestions.filter((s) => !chains.some((c) => sameLanding(c, s))),
    [suggestions, chains]
  );
  const canAdd = Boolean(relay && landing && relay !== landing);

  const add = (items: ProxyChain[]) =>
    onChange([...chains.filter((c) => !items.some((i) => sameLanding(c, i))), ...items]);

  return (
    <FormSection
      title="链式落地"
      accessory={
        <span className="text-[11.5px] text-zinc-500">
          {chains.length > 0 ? `${chains.filter((c) => c.enabled).length} 条已启用` : "中转机 → 落地机"}
        </span>
      }
    >
      {pending.length > 0 && (
        <FormRow
          title={`发现 ${pending.length} 组可串联线路`}
          subtitle={pending.map((s) => `${s.relay} → ${s.landing}`).join("、")}
          icon={<IconTile tone="bg-emerald-500"><Sparkles className="h-[15px] w-[15px]" /></IconTile>}
        >
          <button
            type="button"
            onClick={() => add(pending)}
            className="lg-cta inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium"
          >
            一键串联
          </button>
        </FormRow>
      )}

      {chains.map((c) => {
        const missing = !nodeNames.includes(c.relay) || !nodeNames.includes(c.landing);
        return (
          <FormRow
            key={c.landing}
            title={
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate">{c.relay}</span>
                <span className="shrink-0 text-zinc-500">→</span>
                <span className="truncate">{c.landing}</span>
              </span>
            }
            subtitle={missing ? "当前订阅缺少对应节点，已自动跳过" : "出口保持落地机 IP"}
            icon={<IconTile tone="bg-indigo-500"><Link2 className="h-[15px] w-[15px]" /></IconTile>}
          >
            <Switch
              label={`启用 ${c.relay} → ${c.landing}`}
              checked={c.enabled}
              onChange={(enabled) => onChange(chains.map((x) => (sameLanding(x, c) ? { ...x, enabled } : x)))}
            />
            <button
              type="button"
              aria-label="删除链路"
              onClick={() => onChange(chains.filter((x) => !sameLanding(x, c)))}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-fill hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </FormRow>
        );
      })}

      <div className="ui-row grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] items-center gap-2 px-3.5 py-2.5">
        <select
          aria-label="线路机（中转）"
          value={relay}
          onChange={(e) => setRelay(e.target.value)}
          className="ui-field h-8 min-w-0 truncate text-[12px]"
        >
          <option value="">选择中转线路</option>
          {nodeNames.map((n) => (
            <option key={n} value={n}>{n}</option>
          ))}
        </select>
        <span className="text-[12px] text-zinc-500">→</span>
        <select
          aria-label="落地机（出口）"
          value={landing}
          onChange={(e) => setLanding(e.target.value)}
          className="ui-field h-8 min-w-0 truncate text-[12px]"
        >
          <option value="">选择落地出口</option>
          {nodeNames.filter((n) => n !== relay).map((n) => (
            <option key={n} value={n}>{n}</option>
          ))}
        </select>
        <button
          type="button"
          disabled={!canAdd}
          onClick={() => {
            add([{ relay, landing, enabled: true }]);
            setRelay("");
            setLanding("");
          }}
          className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 text-[12px] font-medium text-zinc-100 disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" />
          串联
        </button>
      </div>
    </FormSection>
  );
};
