import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, Plus, RefreshCw, Search, Wrench, X } from "lucide-react";
import { api, isTauriRuntime } from "../../lib/tauri";
import { cleanLabel } from "../../lib/display";
import { fixGeoipNoResolve } from "../../lib/subscription";
import {
  buildRule,
  filterRules,
  fromLive,
  parseRuleLine,
  parseYamlGroupNames,
  parseYamlRules,
  QUICK_RULES,
  RULE_TYPES,
  ruleTypeLabel,
  targetLabel,
  targetTone,
  type ParsedRule,
  type TargetTone,
} from "../../lib/rules";
import type { ProfileStudio } from "../../hooks/useProfileStudio";
import { FormSection } from "../ui/Controls";
import { IconButton } from "../ui/Primitives";

const TONE: Record<TargetTone, string> = {
  proxy: "bg-sky-500/12 text-sky-300",
  direct: "bg-emerald-500/12 text-emerald-300",
  reject: "bg-rose-500/12 text-rose-300",
};

const LIVE_LIMIT = 300;
const ORDER = ["直连白名单", "我的规则", "订阅 / 内置规则", "国内直连", "兜底"];

const Target: React.FC<{ target: string }> = ({ target }) => (
  <span className={`inline-flex h-5 max-w-[150px] shrink-0 items-center truncate whitespace-nowrap rounded-[6px] px-1.5 text-[11px] font-medium ${TONE[targetTone(target)]}`}>
    {targetLabel(target, cleanLabel)}
  </span>
);

const RuleRow: React.FC<{ rule: ParsedRule; index?: number; onRemove?: () => void }> = ({ rule, index, onRemove }) => (
  <div className="ui-row flex h-10 items-center gap-2.5 px-3.5">
    {index != null && <span className="w-8 shrink-0 text-right font-mono-num text-[11px] text-zinc-500">{index + 1}</span>}
    <span className="w-[68px] shrink-0 truncate text-[11.5px] text-zinc-500">{ruleTypeLabel(rule.type)}</span>
    <span className="min-w-0 flex-1 truncate font-mono-num text-[12px] text-zinc-100" title={rule.raw}>
      {rule.payload || "其余所有流量"}
    </span>
    <ArrowRight className="h-3 w-3 shrink-0 text-zinc-500" />
    <Target target={rule.target} />
    {onRemove && <IconButton label="删除规则" onClick={onRemove} icon={<X className="h-3.5 w-3.5" />} />}
  </div>
);

export const RulesPanel: React.FC<{ studio: ProfileStudio; onToast: (msg: string) => void }> = ({ studio, onToast }) => {
  const { config, persistConfig, engine, composed, runCompose, composeProfileId, profiles } = studio;
  const running = engine.status.phase === "running";
  const [live, setLive] = useState<ParsedRule[] | null>(null);
  const [groups, setGroups] = useState<string[]>([]);
  const [loadingLive, setLoadingLive] = useState(false);
  const [type, setType] = useState("DOMAIN-SUFFIX");
  const [payload, setPayload] = useState("");
  const [target, setTarget] = useState("");
  const [query, setQuery] = useState("");

  const load = useCallback(async () => {
    setLoadingLive(true);
    try {
      if (running && isTauriRuntime()) {
        const [rules, catalog] = await Promise.all([api.proxyRules(), api.proxyCatalog()]);
        setLive(rules ? rules.map(fromLive) : null);
        setGroups((catalog.groups ?? []).map((g) => g.name).filter((n) => n !== "GLOBAL"));
      } else {
        setLive(null);
        await runCompose(composeProfileId, config, profiles);
      }
    } finally {
      setLoadingLive(false);
    }
  }, [composeProfileId, config, profiles, runCompose, running]);

  useEffect(() => {
    void load();
  }, [running, studio.savedConfig]);

  const effective = useMemo(() => live ?? (composed ? parseYamlRules(composed.yaml) : []), [live, composed]);
  const targetOptions = useMemo(() => {
    const fromYaml = groups.length > 0 ? groups : composed ? parseYamlGroupNames(composed.yaml) : [];
    const used = effective.map((r) => r.target).filter((t) => t && targetTone(t) === "proxy");
    return Array.from(new Set([...fromYaml, ...used, "DIRECT", "REJECT"]));
  }, [groups, composed, effective]);
  const proxyTarget = targetOptions.find((t) => targetTone(t) === "proxy") ?? "DIRECT";
  const chosenTarget = target && targetOptions.includes(target) ? target : proxyTarget;

  const mine = useMemo(() => config.customRules.map(parseRuleLine).filter((r): r is ParsedRule => r !== null), [config.customRules]);
  const visible = useMemo(() => filterRules(effective, query), [effective, query]);
  const position = useMemo(() => new Map(effective.map((r, i) => [r, i])), [effective]);
  const fakeIp = config.dnsEnable && config.dnsEnhancedMode === "fake-ip";
  const geoipFix = fakeIp ? fixGeoipNoResolve(config.customRules) : { rules: config.customRules, fixedCount: 0 };
  const meta = RULE_TYPES.find((t) => t.id === type) ?? RULE_TYPES[0];
  const candidate = buildRule(type, payload, chosenTarget);

  const save = (next: string[], msg: string) => void persistConfig({ ...config, customRules: next }).then((ok) => ok && onToast(msg));
  const add = (rule: string | null) => {
    if (!rule) return;
    if (config.customRules.some((r) => r.trim().toUpperCase() === rule.toUpperCase())) {
      onToast("这条规则已存在");
      return;
    }
    save([rule, ...config.customRules.filter((r) => r.trim())], running ? "规则已添加并即时生效" : "规则已保存，开启代理后生效");
    setPayload("");
  };

  return (
    <div className="mx-auto flex max-w-[820px] flex-col gap-4 pb-4">
      <div className="glass-card flex h-11 items-center gap-2 rounded-2xl px-4 text-[11.5px] text-zinc-500">
        <span className="shrink-0 font-medium text-zinc-300">匹配顺序</span>
        {ORDER.map((s, i) => (
          <React.Fragment key={s}>
            {i > 0 && <ArrowRight className="h-3 w-3 shrink-0" />}
            <span className={`shrink-0 whitespace-nowrap ${s === "我的规则" ? "font-medium text-emerald-300" : ""}`}>{s}</span>
          </React.Fragment>
        ))}
        <span className="ml-auto truncate">从上到下，命中即停</span>
      </div>

      <FormSection
        title="我的规则"
        accessory={<span className="text-[11.5px] text-zinc-500">{mine.length > 0 ? `${mine.length} 条 · 优先于订阅规则` : "优先于订阅规则"}</span>}
        footer={meta.noResolve ? "IP 类规则自动附加 no-resolve，避免为匹配而发起 DNS 查询造成泄露。" : undefined}
      >
        <div className="ui-row grid grid-cols-[112px_minmax(0,1fr)_150px_auto] items-center gap-2 px-3.5 py-2.5">
          <select aria-label="规则类型" value={type} onChange={(e) => setType(e.target.value)} className="ui-field h-8 min-w-0 text-[12px]">
            {RULE_TYPES.map((t) => (
              <option key={t.id} value={t.id}>{t.label}</option>
            ))}
          </select>
          <input
            value={payload}
            onChange={(e) => setPayload(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && add(candidate)}
            placeholder={`如 ${meta.placeholder}`}
            aria-label="匹配内容"
            className="ui-field h-8 min-w-0 font-mono-num text-[12px]"
          />
          <select aria-label="走向" value={chosenTarget} onChange={(e) => setTarget(e.target.value)} className="ui-field h-8 min-w-0 truncate text-[12px]">
            {targetOptions.map((t) => (
              <option key={t} value={t}>{targetLabel(t, cleanLabel)}</option>
            ))}
          </select>
          <button
            type="button"
            disabled={!candidate}
            onClick={() => add(candidate)}
            className="lg-cta inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 text-[12px] font-medium disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            添加
          </button>
        </div>
        <div className="ui-row flex flex-wrap items-center gap-1.5 px-3.5 py-2.5">
          <span className="mr-1 text-[11.5px] text-zinc-500">常用</span>
          {QUICK_RULES.map((q) => (
            <button
              key={q.label}
              type="button"
              onClick={() => add(q.rule(proxyTarget))}
              className="inline-flex h-6 items-center whitespace-nowrap rounded-full bg-fill px-2.5 text-[11.5px] text-zinc-300 transition hover:bg-hover hover:text-zinc-100"
            >
              {q.label}
            </button>
          ))}
        </div>
        {geoipFix.fixedCount > 0 && (
          <div className="ui-row flex items-center justify-between gap-3 px-3.5 py-2.5 text-[11.5px] text-amber-300">
            <span className="truncate">{geoipFix.fixedCount} 条 GEOIP 规则缺少 no-resolve，Fake-IP 下可能泄露 DNS</span>
            <button type="button" onClick={() => save(geoipFix.rules, "已补全 no-resolve")} className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 font-medium">
              <Wrench className="h-3 w-3" />
              一键修复
            </button>
          </div>
        )}
        {mine.map((r) => (
          <RuleRow key={r.raw} rule={r} onRemove={() => save(config.customRules.filter((x) => x.trim() !== r.raw), "规则已删除")} />
        ))}
      </FormSection>

      <FormSection
        title={running ? "内核正在使用的规则" : "开启代理后将使用的规则"}
        accessory={
          <span className="flex items-center gap-2">
            <span className="font-mono-num text-[11.5px] text-zinc-500">
              {query ? `${visible.length} / ${effective.length}` : `${effective.length} 条`}
            </span>
            <IconButton label="刷新规则" onClick={() => void load()} icon={<RefreshCw className={`h-3.5 w-3.5 ${loadingLive ? "animate-spin" : ""}`} />} />
          </span>
        }
        footer={visible.length > LIVE_LIMIT ? `仅显示前 ${LIVE_LIMIT} 条，输入关键词定位具体规则。` : undefined}
      >
        <div className="ui-row px-3.5 py-2.5">
          <label className="relative block">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索域名、IP、类型或策略组，如 openai / 直连"
              aria-label="搜索规则"
              className="ui-field h-8 w-full text-[12px]"
              style={{ paddingLeft: 30 }}
            />
          </label>
        </div>
        {visible.length === 0 ? (
          <div className="ui-row px-3.5 py-6 text-center text-[12px] text-zinc-500">{loadingLive ? "正在读取规则…" : query ? "没有匹配的规则" : "暂无规则"}</div>
        ) : (
          visible.slice(0, LIVE_LIMIT).map((r) => <RuleRow key={`${position.get(r)}-${r.raw}`} rule={r} index={position.get(r)} />)
        )}
      </FormSection>
    </div>
  );
};
