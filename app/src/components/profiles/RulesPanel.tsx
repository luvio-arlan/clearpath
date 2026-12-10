import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Apple, ArrowRight, Ban, Check, Clapperboard, Gamepad2, ListTree, Play, Plus, RefreshCw, Search, Send, Wrench, X } from "lucide-react";
import { api, isTauriRuntime } from "../../lib/tauri";
import { cleanLabel } from "../../lib/display";
import { fixGeoipNoResolve } from "../../lib/subscription";
import {
  buildRule,
  filterRules,
  fromLive,
  hasQuickRule,
  matchHost,
  parseRuleLine,
  parseYamlGroupNames,
  parseYamlRules,
  QUICK_RULES,
  RULE_TYPES,
  ruleTypeLabel,
  targetLabel,
  targetTone,
  toggleQuickRule,
  type ParsedRule,
  type TargetTone,
} from "../../lib/rules";
import type { ProfileStudio } from "../../hooks/useProfileStudio";
import { IconTile } from "../ui/Controls";
import { IconButton } from "../ui/Primitives";

const TONE: Record<TargetTone, string> = {
  proxy: "bg-sky-500/12 text-sky-300",
  direct: "bg-emerald-500/12 text-emerald-300",
  reject: "bg-rose-500/12 text-rose-300",
};
const BAR: Record<TargetTone, string> = { proxy: "bg-sky-400", direct: "bg-emerald-400", reject: "bg-rose-400" };
const TONE_NAME: Record<TargetTone, string> = { proxy: "代理", direct: "直连", reject: "拦截" };

const QUICK_ICON: Record<string, { tone: string; icon: React.ReactNode }> = {
  netflix: { tone: "bg-rose-500", icon: <Clapperboard className="h-[15px] w-[15px]" /> },
  youtube: { tone: "bg-red-500", icon: <Play className="h-[14px] w-[14px]" /> },
  telegram: { tone: "bg-sky-500", icon: <Send className="h-[14px] w-[14px]" /> },
  apple: { tone: "bg-zinc-500", icon: <Apple className="h-[15px] w-[15px]" /> },
  steam: { tone: "bg-indigo-500", icon: <Gamepad2 className="h-[15px] w-[15px]" /> },
  ads: { tone: "bg-amber-500", icon: <Ban className="h-[14px] w-[14px]" /> },
};

const LIVE_LIMIT = 300;
const ORDER = ["白名单", "我的规则", "订阅规则", "国内直连", "兜底"];
const HEAD = "flex h-6 items-center justify-between gap-3 px-1";
const TITLE = "text-[12px] font-semibold text-zinc-400";

const Target: React.FC<{ target: string }> = ({ target }) => (
  <span className={`inline-flex h-5 max-w-[140px] shrink-0 items-center truncate whitespace-nowrap rounded-[6px] px-1.5 text-[11px] font-medium ${TONE[targetTone(target)]}`}>
    {targetLabel(target, cleanLabel)}
  </span>
);

const RuleRow: React.FC<{ rule: ParsedRule; index?: number; onRemove?: () => void; highlight?: boolean }> = ({ rule, index, onRemove, highlight }) => (
  <div className={`ui-row flex h-10 shrink-0 items-center gap-2.5 px-3.5 ${highlight ? "bg-emerald-500/8" : ""}`}>
    {index != null && <span className="w-8 shrink-0 text-right font-mono-num text-[11px] text-zinc-500">{index + 1}</span>}
    <span className="w-[64px] shrink-0 truncate text-[11.5px] text-zinc-500">{ruleTypeLabel(rule.type)}</span>
    <span className="min-w-0 flex-1 truncate font-mono-num text-[12px] text-zinc-100" title={rule.raw}>
      {rule.payload || "其余所有流量"}
    </span>
    <ArrowRight className="h-3 w-3 shrink-0 text-zinc-500" />
    <Target target={rule.target} />
    {onRemove && (
      <button type="button" aria-label="删除规则" onClick={onRemove} className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-500 transition hover:bg-hover hover:text-zinc-200">
        <X className="h-3.5 w-3.5" />
      </button>
    )}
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
  }, [running, studio.savedConfig, composeProfileId]);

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
  const verdict = useMemo(() => matchHost(effective, query), [effective, query]);
  const split = useMemo(() => {
    const out: Record<TargetTone, number> = { proxy: 0, direct: 0, reject: 0 };
    for (const r of effective) out[targetTone(r.target)] += 1;
    return out;
  }, [effective]);
  const fakeIp = config.dnsEnable && config.dnsEnhancedMode === "fake-ip";
  const geoipFix = fakeIp ? fixGeoipNoResolve(config.customRules) : { rules: config.customRules, fixedCount: 0 };
  const meta = RULE_TYPES.find((t) => t.id === type) ?? RULE_TYPES[0];
  const candidate = buildRule(type, payload, chosenTarget);
  const liveHint = running ? "规则已即时生效" : "已保存，开启代理后生效";

  const save = (next: string[], msg: string) => void persistConfig({ ...config, customRules: next }).then((ok) => ok && onToast(msg));
  const add = (rule: string | null) => {
    if (!rule) return;
    if (config.customRules.some((r) => r.trim().toUpperCase() === rule.toUpperCase())) {
      onToast("这条规则已存在");
      return;
    }
    save([rule, ...config.customRules.filter((r) => r.trim())], liveHint);
    setPayload("");
  };

  const emptyText = loadingLive ? "正在读取规则…" : query ? "没有包含该文字的规则" : profiles.length === 0 ? "导入订阅后，这里会列出全部规则" : "暂无规则";

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(300px,0.85fr)_minmax(0,1.15fr)] gap-4 pb-1">
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto">
        <section className="flex flex-col gap-1.5">
          <div className={HEAD}>
            <h2 className={TITLE}>添加规则</h2>
            <span className="text-[11.5px] text-zinc-500">优先于订阅规则</span>
          </div>
          <div className="ui-group flex flex-col gap-2 p-3">
            <div className="grid grid-cols-[100px_minmax(0,1fr)] gap-2">
              <select aria-label="规则类型" value={type} onChange={(e) => setType(e.target.value)} className="ui-field !h-9 min-w-0 text-[12.5px]">
                {RULE_TYPES.map((t) => (
                  <option key={t.id} value={t.id}>{t.label}</option>
                ))}
              </select>
              <input
                value={payload}
                onChange={(e) => setPayload(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && add(candidate)}
                placeholder={`如 ${meta.placeholder}`}
                aria-label="匹配内容"
                className="ui-field !h-9 min-w-0 font-mono-num text-[12.5px]"
              />
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
              <select aria-label="走向" value={chosenTarget} onChange={(e) => setTarget(e.target.value)} className="ui-field !h-9 min-w-0 truncate text-[12.5px]">
                {targetOptions.map((t) => (
                  <option key={t} value={t}>走向：{targetLabel(t, cleanLabel)}</option>
                ))}
              </select>
              <button
                type="button"
                disabled={!candidate}
                onClick={() => add(candidate)}
                className="lg-cta inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl px-4 text-[12.5px] font-medium disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" />
                添加
              </button>
            </div>
          </div>
        </section>

        <section className="flex flex-col gap-1.5">
          <div className={HEAD}>
            <h2 className={TITLE}>常用规则</h2>
            <span className="text-[11.5px] text-zinc-500">点一下开启，再点关闭</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {QUICK_RULES.map((q) => {
              const on = hasQuickRule(config.customRules, q);
              const tone: TargetTone = q.target === "proxy" ? "proxy" : q.target === "DIRECT" ? "direct" : "reject";
              return (
                <button
                  key={q.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => save(toggleQuickRule(config.customRules, q, proxyTarget), on ? `已关闭「${q.label}」规则` : liveHint)}
                  className={`glass-card glass-card-hover flex h-[52px] min-w-0 items-center gap-2.5 rounded-2xl px-3 text-left transition ${on ? "ring-[1.5px] ring-inset ring-emerald-500/55" : ""}`}
                >
                  <IconTile tone={QUICK_ICON[q.id]?.tone ?? "bg-zinc-500"}>{QUICK_ICON[q.id]?.icon}</IconTile>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] font-medium text-zinc-100">{q.label}</span>
                    <span className={`block truncate text-[11px] ${on ? "text-emerald-400" : "text-zinc-500"}`}>{on ? "已开启 · " : ""}{TONE_NAME[tone]}</span>
                  </span>
                  {on && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" strokeWidth={2.6} />}
                </button>
              );
            })}
          </div>
        </section>

        <section className="flex flex-col gap-1.5">
          <div className={HEAD}>
            <h2 className={TITLE}>我的规则</h2>
            <span className="font-mono-num text-[11.5px] text-zinc-500">{mine.length} 条</span>
          </div>
          {geoipFix.fixedCount > 0 && (
            <div className="flex h-10 items-center justify-between gap-3 rounded-xl bg-amber-500/10 px-3.5 text-[12px] text-amber-300">
              <span className="truncate">{geoipFix.fixedCount} 条 IP 规则可能泄露 DNS</span>
              <button type="button" onClick={() => save(geoipFix.rules, "已补全 no-resolve")} className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-amber-500/15 px-2.5 font-medium">
                <Wrench className="h-3 w-3" />
                一键修复
              </button>
            </div>
          )}
          {mine.length > 0 ? (
            <div className="ui-group">
              {mine.map((r) => (
                <RuleRow key={r.raw} rule={r} onRemove={() => save(config.customRules.filter((x) => x.trim() !== r.raw), "规则已删除")} />
              ))}
            </div>
          ) : (
            <div className="flex h-[72px] flex-col items-center justify-center gap-0.5 rounded-2xl border border-dashed border-hairline text-center">
              <span className="text-[12.5px] text-zinc-300">还没有自己的规则</span>
              <span className="text-[11.5px] text-zinc-500">在上方输入网址，或开启常用规则</span>
            </div>
          )}
        </section>
      </div>

      <section className="flex min-h-0 flex-col gap-1.5">
        <div className={HEAD}>
          <h2 className={TITLE}>{running ? "内核正在使用的规则" : "开启代理后将使用的规则"}</h2>
          <span className="flex items-center gap-2">
            <span className="font-mono-num text-[11.5px] text-zinc-500">{query && !verdict ? `${visible.length} / ${effective.length}` : `${effective.length} 条`}</span>
            <IconButton label="刷新规则" onClick={() => void load()} icon={<RefreshCw className={`h-3.5 w-3.5 ${loadingLive ? "animate-spin" : ""}`} />} />
          </span>
        </div>
        <div className="ui-group flex min-h-0 flex-1 flex-col">
          <div className="flex h-10 shrink-0 items-center gap-1.5 overflow-hidden px-3.5 text-[11.5px] text-zinc-500" title="从上往下逐条匹配，命中即停">
            {ORDER.map((s, i) => (
              <React.Fragment key={s}>
                {i > 0 && <ArrowRight className="h-3 w-3 shrink-0 opacity-60" />}
                <span className={`inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-md px-1.5 ${s === "我的规则" ? "bg-emerald-500/12 font-medium text-emerald-300" : ""}`}>{s}</span>
              </React.Fragment>
            ))}
          </div>
          {effective.length > 0 && (
            <div className="flex shrink-0 flex-col gap-2 px-3.5 py-2.5">
              <div className="flex h-1.5 overflow-hidden rounded-full bg-fill">
                {(Object.keys(split) as TargetTone[]).map((k) => split[k] > 0 && <span key={k} className={BAR[k]} style={{ width: `${(split[k] / effective.length) * 100}%` }} />)}
              </div>
              <div className="flex items-center gap-4 text-[11.5px] text-zinc-400">
                {(Object.keys(split) as TargetTone[]).map((k) => (
                  <span key={k} className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap">
                    <span className={`h-1.5 w-1.5 rounded-full ${BAR[k]}`} />
                    {TONE_NAME[k]}
                    <span className="font-mono-num text-zinc-200">{split[k]}</span>
                  </span>
                ))}
              </div>
            </div>
          )}
          <div className="shrink-0 px-3.5 py-2.5">
            <label className="relative block">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="输入网址看它怎么走，或搜索规则"
                aria-label="搜索规则"
                className="ui-field !h-9 w-full text-[12.5px]"
                style={{ paddingLeft: 32 }}
              />
            </label>
          </div>
          {verdict && (
            <div className="shrink-0 px-3.5 py-2.5">
              {verdict.hit ? (
                <div className="flex min-w-0 items-center gap-2 text-[12.5px] text-zinc-300">
                  <span className="truncate font-mono-num text-zinc-100">{verdict.host}</span>
                  <ArrowRight className="h-3 w-3 shrink-0 text-zinc-500" />
                  <Target target={verdict.hit.rule.target} />
                  <span className="shrink-0 whitespace-nowrap text-[11.5px] text-zinc-500">第 {verdict.hit.index + 1} 条命中</span>
                </div>
              ) : (
                <div className="text-[12.5px] text-zinc-400">没有规则能判断 {verdict.host}</div>
              )}
              {verdict.maybe && (!verdict.hit || verdict.maybe.index < verdict.hit.index) && (
                <div className="mt-1 truncate text-[11.5px] text-amber-300">
                  第 {verdict.maybe.index + 1} 条「{ruleTypeLabel(verdict.maybe.rule.type)} {verdict.maybe.rule.payload}」可能更早命中
                </div>
              )}
            </div>
          )}
          {verdict?.hit ? (
            <div className="min-h-0 flex-1 overflow-y-auto border-t border-hairline">
              <RuleRow rule={verdict.hit.rule} index={verdict.hit.index} highlight />
            </div>
          ) : visible.length === 0 ? (
            <div className="flex min-h-[120px] flex-1 flex-col items-center justify-center gap-2 text-center">
              <ListTree className="h-6 w-6 text-zinc-500" strokeWidth={1.6} />
              <span className="text-[12.5px] text-zinc-400">{emptyText}</span>
            </div>
          ) : (
            <div className="min-h-0 flex-1 divide-y divide-hairline overflow-y-auto border-t border-hairline">
              {visible.slice(0, LIVE_LIMIT).map((r) => (
                <RuleRow key={`${position.get(r)}-${r.raw}`} rule={r} index={position.get(r)} />
              ))}
              {visible.length > LIVE_LIMIT && <div className="px-3.5 py-3 text-center text-[11.5px] text-zinc-500">仅显示前 {LIVE_LIMIT} 条，输入关键词定位</div>}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
