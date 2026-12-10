import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Apple, ArrowRight, Ban, Check, Clapperboard, Gamepad2, ListTree, Play, Plus, RefreshCw, Search, Send, Wrench, X } from "lucide-react";
import { api, isTauriRuntime } from "../../lib/tauri";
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
  targetTone,
  toggleQuickRule,
  type ParsedRule,
  type TargetTone,
} from "../../lib/rules";
import { detectAiTarget, resolveRouteExits, summarizeDestinations, type GroupLeaf, type RouteExit } from "../../lib/ruleExits";
import { useExitState } from "../../hooks/useExitProfile";
import type { ProfileStudio } from "../../hooks/useProfileStudio";
import { IconTile } from "../ui/Controls";
import { IconButton } from "../ui/Primitives";
import { Select } from "../ui/Select";
import { DestinationRow, ExitInline, ExitMark, routeName } from "./RouteExit";

const TONE: Record<TargetTone, string> = {
  proxy: "bg-sky-500/12 text-sky-300",
  direct: "bg-emerald-500/12 text-emerald-300",
  reject: "bg-fill text-zinc-400",
};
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
const SH = "[@media(max-height:700px)]";

const SectionHead: React.FC<{ title: string; hint?: string; children?: React.ReactNode }> = ({ title, hint, children }) => (
  <div className="flex h-8 shrink-0 items-center justify-between gap-3 px-1">
    <h2 title={hint} className="truncate text-[13.5px] font-semibold text-zinc-100">{title}</h2>
    {children && <span className="flex shrink-0 items-center gap-2">{children}</span>}
  </div>
);

const Target: React.FC<{ target: string }> = ({ target }) => (
  <span className={`inline-flex h-[22px] max-w-[140px] shrink-0 items-center truncate whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium ${TONE[targetTone(target)]}`}>
    {routeName(target)}
  </span>
);

const RuleRow: React.FC<{ rule: ParsedRule; index?: number; exit?: RouteExit; onRemove?: () => void; highlight?: boolean }> = ({ rule, index, exit, onRemove, highlight }) => (
  <div data-hit={highlight || undefined} className={`ui-row flex h-11 shrink-0 items-center gap-2.5 px-3.5 ${highlight ? "bg-sky-500/10 shadow-[inset_3px_0_0_var(--color-sky-400)]" : ""}`}>
    {index != null && <span className="w-7 shrink-0 text-right font-mono-num text-[11.5px] text-zinc-500">{index + 1}</span>}
    <span className="w-[64px] shrink-0 truncate text-[12px] text-zinc-400">{ruleTypeLabel(rule.type)}</span>
    <span className="min-w-0 flex-1 truncate font-mono-num text-[13px] text-zinc-100" title={rule.raw}>
      {rule.payload || "其余所有流量"}
    </span>
    <Target target={rule.target} />
    {exit !== undefined && <ExitMark exit={exit} />}
    {onRemove && (
      <button type="button" aria-label="删除规则" onClick={onRemove} className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-hover hover:text-zinc-200">
        <X className="h-3.5 w-3.5" />
      </button>
    )}
  </div>
);

const exitHint = (exit: RouteExit | undefined): string | undefined => {
  if (!exit) return undefined;
  if (exit.kind === "measured" && exit.detail) return `${exit.detail.countryCode ?? ""} ${exit.detail.ipKindLabel || ""}`.trim() || exit.detail.ip;
  if (exit.kind === "unmeasured") return "未实测";
  return undefined;
};

export const RulesPanel: React.FC<{ studio: ProfileStudio; onToast: (msg: string) => void }> = ({ studio, onToast }) => {
  const { config, persistConfig, engine, composed, runCompose, composeProfileId, profiles } = studio;
  const running = engine.status.phase === "running";
  const exitState = useExitState();
  const [live, setLive] = useState<ParsedRule[] | null>(null);
  const [groups, setGroups] = useState<GroupLeaf[]>([]);
  const [loadingLive, setLoadingLive] = useState(false);
  const [type, setType] = useState("DOMAIN-SUFFIX");
  const [payload, setPayload] = useState("");
  const [target, setTarget] = useState("");
  const [query, setQuery] = useState("");
  const [focus, setFocus] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadingLive(true);
    try {
      if (running && isTauriRuntime()) {
        const [rules, catalog] = await Promise.all([api.proxyRules(), api.proxyCatalog()]);
        setLive(rules ? rules.map(fromLive) : null);
        setGroups((catalog.groups ?? []).filter((g) => g.name !== "GLOBAL").map((g) => ({ name: g.name, leaf: g.leaf })));
      } else {
        setLive(null);
        if (!isTauriRuntime()) {
          const { buildPreviewCatalog } = await import("../../lib/preview");
          setGroups((buildPreviewCatalog().groups ?? []).map((g) => ({ name: g.name, leaf: g.leaf })));
        } else setGroups([]);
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
    const names = groups.length > 0 ? groups.map((g) => g.name) : composed ? parseYamlGroupNames(composed.yaml) : [];
    const used = effective.map((r) => r.target).filter((t) => t && targetTone(t) === "proxy");
    return Array.from(new Set([...names, ...used, "DIRECT", "REJECT"]));
  }, [groups, composed, effective]);
  const exits = useMemo(
    () => resolveRouteExits([...targetOptions, ...effective.map((r) => r.target)], groups, exitState.profile, detectAiTarget(effective)),
    [targetOptions, effective, groups, exitState.profile]
  );
  const destinations = useMemo(() => summarizeDestinations(effective, exits), [effective, exits]);
  const proxyTarget = targetOptions.find((t) => targetTone(t) === "proxy") ?? "DIRECT";
  const chosenTarget = target && targetOptions.includes(target) ? target : proxyTarget;

  const mine = useMemo(() => config.customRules.map(parseRuleLine).filter((r): r is ParsedRule => r !== null), [config.customRules]);
  const position = useMemo(() => new Map(effective.map((r, i) => [r, i])), [effective]);
  const verdict = useMemo(() => matchHost(effective, query), [effective, query]);
  const visible = useMemo(() => {
    const byQuery = verdict ? effective : filterRules(effective, query);
    return focus ? byQuery.filter((r) => r.target === focus) : byQuery;
  }, [effective, query, focus, verdict]);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>("[data-hit]")?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [verdict?.hit?.index]);
  const fakeIp = config.dnsEnable && config.dnsEnhancedMode === "fake-ip";
  const geoipFix = fakeIp ? fixGeoipNoResolve(config.customRules) : { rules: config.customRules, fixedCount: 0 };
  const meta = RULE_TYPES.find((t) => t.id === type) ?? RULE_TYPES[0];
  const candidate = buildRule(type, payload, chosenTarget);
  const liveHint = running ? "规则已即时生效" : "已保存，开启代理后生效";
  const hitExit = verdict?.hit ? exits.get(verdict.hit.rule.target) : undefined;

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

  const emptyText = loadingLive ? "正在读取规则…" : query || focus ? "没有符合条件的规则" : profiles.length === 0 ? "导入订阅后，这里会列出全部规则" : "暂无规则";

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(300px,0.82fr)_minmax(0,1.18fr)] gap-5 pb-1">
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto">
        <section className="flex flex-col gap-2">
          <SectionHead title="添加规则" hint="自定义规则排在订阅规则之前，优先命中" />
          <div className="ui-group flex flex-col gap-2 p-3">
            <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-2">
              <Select aria-label="规则类型" value={type} onChange={setType} options={RULE_TYPES.map((t) => ({ value: t.id, label: t.label }))} menuMinWidth={150} />
              <input
                value={payload}
                onChange={(e) => setPayload(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && add(candidate)}
                placeholder={`如 ${meta.placeholder}`}
                aria-label="匹配内容"
                className="ui-field !h-9 min-w-0 !rounded-[10px] font-mono-num text-[13px]"
              />
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
              <Select
                aria-label="走向"
                prefix="走向"
                value={chosenTarget}
                onChange={setTarget}
                menuMinWidth={260}
                options={targetOptions.map((t) => ({ value: t, label: routeName(t), hint: exitHint(exits.get(t)) }))}
              />
              <button
                type="button"
                disabled={!candidate}
                onClick={() => add(candidate)}
                className="lg-cta inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-[10px] px-4 text-[13px] font-medium disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" />
                添加
              </button>
            </div>
          </div>
        </section>

        <section className="flex flex-col gap-2">
          <SectionHead title="常用规则" hint="点一下开启，再点关闭" />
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
                  className={`glass-card glass-card-hover flex h-[54px] min-w-0 items-center gap-2.5 rounded-2xl px-3 text-left transition ${on ? "ring-[1.5px] ring-inset ring-emerald-500/55" : ""}`}
                >
                  <IconTile tone={QUICK_ICON[q.id]?.tone ?? "bg-zinc-500"}>{QUICK_ICON[q.id]?.icon}</IconTile>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-zinc-100">{q.label}</span>
                    <span className={`block truncate text-[12px] ${on ? "text-emerald-400" : "text-zinc-500"}`}>{on ? "已开启 · " : ""}{TONE_NAME[tone]}</span>
                  </span>
                  {on && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" strokeWidth={2.6} />}
                </button>
              );
            })}
          </div>
        </section>

        <section className="flex flex-col gap-2">
          <SectionHead title="我的规则">
            <span className="font-mono-num text-[12px] text-zinc-500">{mine.length} 条</span>
          </SectionHead>
          {geoipFix.fixedCount > 0 && (
            <div className="flex h-10 items-center justify-between gap-3 rounded-xl bg-amber-500/10 px-3.5 text-[12.5px] text-amber-300">
              <span className="truncate">{geoipFix.fixedCount} 条 IP 规则可能泄露 DNS</span>
              <button type="button" onClick={() => save(geoipFix.rules, "已补全 no-resolve")} className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-amber-500/15 px-2.5 font-medium">
                <Wrench className="h-3 w-3" />
                一键修复
              </button>
            </div>
          )}
          {mine.length > 0 ? (
            <div className="ui-group">
              {mine.map((r) => (
                <RuleRow key={r.raw} rule={r} exit={exits.get(r.target)} onRemove={() => save(config.customRules.filter((x) => x.trim() !== r.raw), "规则已删除")} />
              ))}
            </div>
          ) : (
            <div className="flex h-[76px] flex-col items-center justify-center gap-1 rounded-2xl border border-dashed border-hairline text-center">
              <span className="text-[13px] text-zinc-300">还没有自己的规则</span>
              <span className="text-[12px] text-zinc-500">在上方输入网址，或开启常用规则</span>
            </div>
          )}
        </section>
      </div>

      <section className={`flex min-h-0 flex-col gap-3 ${SH}:gap-2`}>
        <SectionHead title={running ? "规则走向" : "规则走向 · 开启代理后生效"} hint="从上往下逐条匹配，命中即停：白名单 → 国内 App → 我的规则 → 订阅规则 → 国内直连 → 兜底">
          <span className="font-mono-num text-[12px] text-zinc-500">{effective.length} 条</span>
          <IconButton label="刷新规则与出口" onClick={() => { void load(); void exitState.refresh(); }} icon={<RefreshCw className={`h-3.5 w-3.5 ${loadingLive || exitState.loading ? "animate-spin" : ""}`} />} />
        </SectionHead>

        <div className="ui-group shrink-0 p-3">
          <label className="relative block">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="输入网址，看它从哪个出口出去"
              aria-label="测试网址或搜索规则"
              className="ui-field !h-10 w-full !rounded-xl text-[13.5px]"
              style={{ paddingLeft: 36 }}
            />
          </label>
          {verdict && (
            <div className="mt-3 flex flex-col gap-2.5 rounded-xl bg-fill px-3.5 py-3">
              <div className="flex min-w-0 items-baseline justify-between gap-3">
                <span className="truncate font-mono-num text-[14px] font-semibold text-zinc-50">{verdict.host}</span>
                {verdict.hit && (
                  <span className="shrink-0 whitespace-nowrap text-[12px] text-zinc-500" title={verdict.hit.rule.raw}>
                    第 {verdict.hit.index + 1} 条 · {ruleTypeLabel(verdict.hit.rule.type)}
                  </span>
                )}
              </div>
              {verdict.hit ? (
                <div className="flex min-w-0 items-center gap-2.5">
                  <Target target={verdict.hit.rule.target} />
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  {hitExit ? <ExitInline exit={hitExit} /> : <span className="text-[12.5px] text-zinc-500">出口未知</span>}
                </div>
              ) : (
                <div className="text-[13px] text-zinc-400">没有规则能判断这个网址</div>
              )}
              {verdict.maybe && (!verdict.hit || verdict.maybe.index < verdict.hit.index) && (
                <div className="truncate text-[12px] text-amber-300" title={verdict.maybe.rule.raw}>
                  第 {verdict.maybe.index + 1} 条「{ruleTypeLabel(verdict.maybe.rule.type)} {verdict.maybe.rule.payload}」可能更早命中
                </div>
              )}
            </div>
          )}
        </div>

        {destinations.length > 0 && !verdict && (
          <div className={`ui-group flex max-h-[212px] shrink-0 flex-col overflow-y-auto ${SH}:max-h-[160px]`}>
            {destinations.map((d) => (
              <DestinationRow key={d.exit.target} dest={d} active={focus === d.exit.target} onClick={() => setFocus((f) => (f === d.exit.target ? null : d.exit.target))} />
            ))}
          </div>
        )}

        <div className="ui-group flex min-h-[140px] flex-1 flex-col">
          {focus && (
            <div className="flex h-10 shrink-0 items-center justify-between gap-2 px-3.5">
              <span className="truncate text-[12.5px] text-zinc-400">
                只看走 <span className="font-medium text-zinc-100">{routeName(focus)}</span> 的规则 · {visible.length} 条
              </span>
              <button type="button" onClick={() => setFocus(null)} className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-[12px] text-zinc-400 transition hover:bg-hover hover:text-zinc-100">
                <X className="h-3.5 w-3.5" />
                清除
              </button>
            </div>
          )}
          {visible.length === 0 ? (
            <div className="flex min-h-[120px] flex-1 flex-col items-center justify-center gap-2 text-center">
              <ListTree className="h-6 w-6 text-zinc-500" strokeWidth={1.6} />
              <span className="text-[13px] text-zinc-400">{emptyText}</span>
            </div>
          ) : (
            <div ref={listRef} className="min-h-0 flex-1 divide-y divide-hairline overflow-y-auto">
              {visible.slice(0, LIVE_LIMIT).map((r) => (
                <RuleRow key={`${position.get(r)}-${r.raw}`} rule={r} index={position.get(r)} exit={exits.get(r.target)} highlight={verdict?.hit?.rule === r} />
              ))}
              {visible.length > LIVE_LIMIT && <div className="px-3.5 py-3 text-center text-[12px] text-zinc-500">仅显示前 {LIVE_LIMIT} 条，输入关键词定位</div>}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};

