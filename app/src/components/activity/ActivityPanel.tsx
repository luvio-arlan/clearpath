import type React from "react";
import { lazy, memo, Suspense, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Ban, Cable, Check, ChevronRight, CircleHelp, Network, Route, Unplug, Waypoints, X, type LucideIcon } from "lucide-react";
import { ConfirmModal } from "../AnimatedModal";
import { SegmentedControl } from "../ui/Controls";
import { PillButton, StatusDot, type Tone } from "../ui/Primitives";
import { formatBytes, formatSpeedInline } from "../../lib/format";
import {
  connTone,
  connectionAddress,
  planDisconnect,
  ROUTE_LABEL,
  type ClosePlan,
  filterConnections,
  formatDuration,
  groupByProcess,
  routePath,
  ruleText,
  sortConnections,
  summarizeConnections,
  type ConnRow,
  type ConnSort,
  type ConnTone,
} from "../../lib/activity";
import { useConnections } from "../../hooks/useActivity";
import { PagedList } from "../ui/PagedList";
import { KernelLogPane } from "./KernelLogPane";
import { PaneHeader, type ActivityPane } from "./PaneHeader";

const RequestInspector = lazy(() => import("./RequestInspector"));

const SORTS = [
  { id: "recent", label: "最新" },
  { id: "speed", label: "速率" },
  { id: "traffic", label: "流量" },
] as const;

const TONE_DOT: Record<ConnTone, Tone> = { proxy: "sky", direct: "emerald", reject: "rose", other: "zinc" };
const rateText = (bps: number | null) => (bps === null ? "—" : formatSpeedInline(bps));

const METRICS: { id: ConnTone | null; label: string; icon: LucideIcon }[] = [
  { id: null, label: "活动连接", icon: Network },
  { id: "proxy", label: "代理连接", icon: Waypoints },
  { id: "direct", label: "直连", icon: Route },
  { id: "reject", label: "拦截", icon: Ban },
  { id: "other", label: "其他", icon: CircleHelp },
];

const ConnectionDetails = memo(function ConnectionDetails({ row, address }: { row: ConnRow; address: string }) {
  const tone = connTone(row.chains);
  const route = routePath(row.chains);
  const meta = [row.network.toUpperCase(), ruleText(row), route].filter(Boolean).join(" · ");
  return (
    <>
      <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-zinc-400">
        <StatusDot tone={TONE_DOT[tone]} />
        {ROUTE_LABEL[tone]}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-[4px]">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-mono-num text-[13px] font-medium text-zinc-100" title={address}>
            {address}
          </span>
          {row.process && (
            <span data-tip-overflow="" className="max-w-[32%] shrink-0 truncate rounded bg-fill px-1.5 text-[11.5px] text-zinc-500">
              {row.process}
            </span>
          )}
        </div>
        <span className="truncate text-[11.5px] text-zinc-500" title={meta}>
          {meta}
        </span>
      </div>
      <div className="flex w-[90px] shrink-0 flex-col items-end font-mono-num text-[12px]">
        <span className="flex items-center gap-1 whitespace-nowrap text-zinc-200">
          <ArrowDown size={12} className="text-emerald-400" aria-hidden />
          <span className="sr-only">下载</span>
          {rateText(row.downBps)}
        </span>
        <span className="flex items-center gap-1 whitespace-nowrap text-zinc-500">
          <ArrowUp size={12} className="text-sky-400" aria-hidden />
          <span className="sr-only">上传</span>
          {rateText(row.upBps)}
        </span>
      </div>
      <div className="flex w-[72px] shrink-0 flex-col items-end font-mono-num text-[12px] text-zinc-400">
        <span className="whitespace-nowrap">{formatBytes(row.download)}</span>
        <span className="whitespace-nowrap text-zinc-500">{formatBytes(row.upload)}</span>
      </div>
    </>
  );
});

const ConnectionRow: React.FC<{ row: ConnRow; now: number; closing: boolean; onClose: () => void }> = ({ row, now, closing, onClose }) => {
  const address = connectionAddress(row);
  return (
    <div className="activity-connection flex h-[58px] items-center gap-3.5 px-4 hover:bg-hover">
      <ConnectionDetails row={row} address={address} />
      <span className="w-[48px] shrink-0 whitespace-nowrap text-right font-mono-num text-[12px] text-zinc-400">
        {row.startMs > 0 ? formatDuration(now - row.startMs) : "—"}
      </span>
      <button
        type="button"
        aria-label={`断开 ${address} ${row.process}`}
        disabled={closing || !row.id}
        title="断开这条连接"
        onClick={onClose}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-hover hover:text-rose-300"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};

const Empty: React.FC<{ title: string; hint?: string }> = ({ title, hint }) => (
  <div className="flex min-h-[120px] flex-1 flex-col items-center justify-center gap-2 text-center">
    <Cable className="h-6 w-6 text-zinc-500" strokeWidth={1.6} />
    <span className="text-[13px] text-zinc-300">{title}</span>
    {hint && <span className="max-w-[360px] truncate text-[12px] text-zinc-500">{hint}</span>}
  </div>
);

function ConnectionStats({
  stats,
  tone,
  onPick,
}: {
  stats: ReturnType<typeof summarizeConnections> | null;
  tone: ConnTone | null;
  onPick: (tone: ConnTone | null) => void;
}) {
  return (
    <fieldset className="grid min-w-0 shrink-0 grid-flow-col auto-cols-fr gap-3" aria-label="按连接类型筛选">
      {METRICS.map(({ id, label, icon: Icon }) => {
        if (id === "other" && !stats?.other && tone !== "other") return null;
        const active = tone === id;
        return (
          <button
            key={id ?? "all"}
            type="button"
            aria-pressed={active}
            onClick={() => onPick(id)}
            className="activity-stat glass-card glass-card-hover relative flex min-w-0 flex-col gap-1 rounded-2xl px-3.5 py-2.5 text-left"
          >
            <span className="flex items-center gap-1.5 text-[12px] text-zinc-400">
              <Icon size={14} aria-hidden />
              {label}
            </span>
            <span className="font-mono-num text-[length:var(--type-metric)] font-semibold leading-6 text-zinc-50">{stats ? stats[id ?? "total"] : "—"}</span>
            {active && <Check size={15} className="absolute right-3 top-3" strokeWidth={2.5} aria-hidden />}
          </button>
        );
      })}
    </fieldset>
  );
}

const ConnectionSummary: React.FC<{
  ready: boolean;
  rates: ReturnType<typeof summarizeConnections>;
  total: number;
  appCount: number | null;
  process: string | null;
  filtered: boolean;
  removeApp: () => void;
  reset: () => void;
}> = ({ ready, rates, total, appCount, process, filtered, removeApp, reset }) => (
  <div className="flex h-6 shrink-0 items-center gap-2 px-1 text-[12px] text-zinc-400">
    {ready && (
      <span className="shrink-0 font-mono-num">
        {appCount !== null && `${appCount} 个应用 · `}
        {filtered ? `匹配 ${rates.total} / ${total} 条连接` : `${rates.total} 条连接`}
      </span>
    )}
    {process !== null && (
      <button
        type="button"
        className="lg-glass-pill flex min-w-0 items-center gap-1 px-2 py-1"
        aria-label={`移除应用筛选 ${process || "未知应用"}`}
        onClick={removeApp}
      >
        <span className="truncate">{process || "未知应用"}</span>
        <X size={13} />
      </button>
    )}
    {filtered && (
      <button type="button" className="shrink-0 rounded-lg px-2 py-1 font-medium text-sky-300 hover:bg-hover" onClick={reset}>
        清除筛选
      </button>
    )}
    <span className="ml-auto flex shrink-0 items-center gap-1 font-mono-num" title={filtered ? "匹配连接的下载和上传速率" : "所有活动连接的下载和上传速率"}>
      <ArrowDown size={13} className="text-emerald-400" aria-hidden />
      <span className="sr-only">下载</span>
      {ready ? rateText(rates.downBps) : "—"}
      <ArrowUp size={13} className="ml-2 text-sky-400" aria-hidden />
      <span className="sr-only">上传</span>
      {ready ? rateText(rates.upBps) : "—"}
    </span>
  </div>
);

const ConnectionList: React.FC<{
  grouped: boolean;
  apps: ReturnType<typeof groupByProcess>;
  visible: ConnRow[];
  empty: boolean;
  ready: boolean;
  error: string | null;
  closing: boolean;
  onApp: (id: string) => void;
  onClose: (id: string) => void;
}> = ({ grouped, apps, visible, empty, ready, error, closing, onApp, onClose }) => {
  const count = grouped ? apps.length : visible.length;
  const now = Date.now();
  return (
    <div className="ui-group flex min-h-[140px] flex-1 flex-col">
      {ready && count > 0 && (
        <div className={`flex h-8 shrink-0 items-center bg-fill px-4 text-right text-[11px] font-medium text-zinc-400 ${grouped ? "gap-4" : "gap-3.5"}`}>
          <span className="flex-1 text-left">{grouped ? "应用与连接数" : "目标与应用"}</span>
          {grouped ? (
            <>
              <span className="w-[100px]">下载速率</span>
              <span className="w-[100px]">上传速率</span>
              <span className="w-[84px]">总流量</span>
              <span className="w-[15px]" />
            </>
          ) : (
            <>
              <span className="w-[90px]">实时速率</span>
              <span className="w-[72px]">累计流量</span>
              <span className="w-[48px]">时长</span>
              <span className="w-7" />
            </>
          )}
        </div>
      )}
      {error ? (
        <Empty title="暂时无法读取连接" hint="请检查代理是否已开启，稍后会自动重试" />
      ) : !ready ? (
        <Empty title="正在读取连接…" />
      ) : count === 0 ? (
        <Empty title={empty ? "暂无活动连接" : "没有符合条件的连接"} />
      ) : grouped ? (
        <PagedList rows={apps}>
          {(group) => (
            <button
              key={group.id}
              type="button"
              className="flex h-[58px] w-full items-center gap-4 px-4 text-left hover:bg-hover"
              onClick={() => onApp(group.id)}
            >
              <span className="flex min-w-0 flex-1 flex-col gap-[4px]">
                <span data-tip-overflow="" className="truncate text-[13px] font-semibold">
                  {group.id || "未知应用"}
                </span>
                <span className="truncate text-[11.5px] text-zinc-400">
                  {group.count} 条连接 · 代理 {group.proxy} · 直连 {group.direct}
                  {group.reject > 0 && ` · 拦截 ${group.reject}`}
                  {group.count > group.proxy + group.direct + group.reject && ` · 其他 ${group.count - group.proxy - group.direct - group.reject}`}
                </span>
              </span>
              <span className="w-[100px] shrink-0 text-right font-mono-num text-[12px] text-zinc-300">↓ {rateText(group.downBps)}</span>
              <span className="w-[100px] shrink-0 text-right font-mono-num text-[12px] text-zinc-300">↑ {rateText(group.upBps)}</span>
              <span className="w-[84px] shrink-0 text-right font-mono-num text-[12px] text-zinc-400">{formatBytes(group.download + group.upload)}</span>
              <ChevronRight size={15} className="shrink-0 text-zinc-400" />
            </button>
          )}
        </PagedList>
      ) : (
        <PagedList rows={visible}>{(r) => <ConnectionRow key={r.id} row={r} now={now} closing={closing} onClose={() => onClose(r.id)} />}</PagedList>
      )}
    </div>
  );
};

const ConnectionsPane: React.FC<{ pane: ActivityPane; onPane: (p: ActivityPane) => void; onToast: (msg: string) => void }> = ({ pane, onPane, onToast }) => {
  const { rows, error, loaded, close, closeAll, closeMatches } = useConnections();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ConnSort>("recent");
  const [tone, setTone] = useState<ConnTone | null>(null);
  const [plan, setPlan] = useState<ClosePlan | null>(null);
  const [closing, setClosing] = useState(false);
  const [process, setProcess] = useState<string | null>(null);
  const grouped = pane === "processes";
  const stats = useMemo(() => summarizeConnections(rows), [rows]);
  const filtered = tone !== null || process !== null || query.trim() !== "";
  const matches = useMemo(() => (filtered ? filterConnections(rows, query, tone, process) : rows), [filtered, rows, query, tone, process]);
  const rates = useMemo(() => (filtered ? summarizeConnections(matches) : stats), [filtered, matches, stats]);
  const visible = useMemo(() => (grouped ? [] : sortConnections(matches, sort)), [grouped, matches, sort]);
  const apps = useMemo(() => (grouped ? sortConnections(groupByProcess(matches), sort) : []), [matches, grouped, sort]);
  const listKey = JSON.stringify([pane, query, tone, sort, process]);
  const ready = loaded && !error;
  const pick = (next: ConnTone | null) => setTone((t) => (t === next ? null : next));
  const fail = (e: unknown) => onToast(typeof e === "string" ? e : "断开失败");
  const disconnect = async (action: ClosePlan) => {
    if (action.scope === "all") {
      await closeAll();
      onToast("已断开全部连接");
      return;
    }
    const { confirmed, skipped, failed } = await closeMatches(action.targets);
    onToast(
      [`已断开 ${confirmed} 条`, skipped ? `跳过 ${skipped} 条已变化或无法核实的连接` : "", failed ? `${failed} 条未确认断开` : ""].filter(Boolean).join(" · "),
    );
  };

  return (
    <>
      <PaneHeader
        pane={pane}
        onPane={(next) => {
          setProcess(null);
          onPane(next);
        }}
        query={query}
        onQuery={setQuery}
        placeholder="应用、域名、规则或线路"
      >
        <SegmentedControl label="连接排序" size="sm" value={sort} options={SORTS} onChange={setSort} />
        <PillButton
          icon={<Unplug className="h-3.5 w-3.5" />}
          title={filtered ? "仅断开当前筛选匹配的连接，包含其他页" : "断开内核的所有连接"}
          disabled={!ready || !matches.length || closing}
          onClick={() => setPlan(planDisconnect(matches, filtered))}
        >
          {closing ? "断开中" : filtered ? "断开匹配项" : "全部断开"}
        </PillButton>
      </PaneHeader>

      <ConnectionStats stats={ready ? stats : null} tone={tone} onPick={pick} />
      <ConnectionSummary
        ready={ready}
        rates={rates}
        total={rows.length}
        appCount={grouped ? apps.length : null}
        process={process}
        filtered={filtered}
        removeApp={() => setProcess(null)}
        reset={() => {
          setQuery("");
          setTone(null);
          setProcess(null);
        }}
      />

      <ConfirmModal
        open={plan !== null}
        title={plan?.scope === "matches" ? `断开匹配的 ${plan.targets.length} 条连接？` : "断开全部连接？"}
        danger
        confirmLabel={plan?.scope === "matches" ? "断开匹配项" : "全部断开"}
        onClose={() => setPlan(null)}
        message={
          plan?.scope === "matches"
            ? "仅处理打开此对话框时匹配的连接，包含所有分页。新建的连接和其他连接会保留。相关下载、通话或远程会话可能中断。"
            : "这会断开内核的所有连接，包括确认前新建的连接。下载、通话和远程会话可能中断。"
        }
        onConfirm={() => {
          if (closing || !plan) return;
          setClosing(true);
          void disconnect(plan)
            .catch(fail)
            .finally(() => setClosing(false));
        }}
      />

      <ConnectionList
        key={listKey}
        grouped={grouped}
        apps={apps}
        visible={visible}
        empty={!rows.length}
        ready={ready}
        error={error}
        closing={closing}
        onApp={(id) => {
          setProcess(id);
          onPane("conns");
        }}
        onClose={(id) => void close(id).catch(fail)}
      />
    </>
  );
};

export const ActivityPanel: React.FC<{ onToast: (msg: string) => void }> = ({ onToast }) => {
  const [pane, setPane] = useState<ActivityPane>("conns");
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-[var(--stack-gap)] pb-1">
      {pane === "inspect" && (
        <Suspense fallback={<div className="line-skeleton h-20 rounded-xl" />}>
          <RequestInspector onPane={setPane} onToast={onToast} />
        </Suspense>
      )}
      {pane === "logs" && <KernelLogPane pane={pane} onPane={setPane} />}
      {(pane === "conns" || pane === "processes") && <ConnectionsPane pane={pane} onPane={setPane} onToast={onToast} />}
    </div>
  );
};
