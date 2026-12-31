import type React from "react";
import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Cable, ChevronRight, Unplug, X } from "lucide-react";
import { ConfirmModal } from "../AnimatedModal";
import { SegmentedControl } from "../ui/Controls";
import { PillButton, StatusDot, type Tone } from "../ui/Primitives";
import { formatBytes, formatSpeedInline } from "../../lib/format";
import {
  connTone,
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
import { ActivityList } from "./ActivityList";
import { KernelLogPane } from "./KernelLogPane";
import { PaneHeader, type ActivityPane } from "./PaneHeader";

const SORTS = [
  { id: "recent", label: "最新" },
  { id: "speed", label: "速率" },
  { id: "traffic", label: "流量" },
] as const;

const TONE_DOT: Record<ConnTone, Tone> = { proxy: "sky", direct: "emerald", reject: "rose" };

const rateText = (bps: number | null) => (bps === null ? "—" : formatSpeedInline(bps));

const Stat: React.FC<{ label: string; value: React.ReactNode; active: boolean; onClick: () => void }> = ({ label, value, active, onClick }) => {
  const body = (
    <>
      <span className="truncate text-[11px] text-zinc-500">{label}</span>
      <span className="truncate font-mono-num text-[17px] font-semibold leading-6 text-zinc-50">{value}</span>
    </>
  );
  const cls = "glass-card flex h-[72px] min-w-0 flex-col justify-center gap-[5px] rounded-2xl px-4 text-left";
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`${cls} glass-card-hover transition ${active ? "outline outline-[1.5px] -outline-offset-[1.5px] outline-sky-500/60" : ""}`}
    >
      {body}
    </button>
  );
};

const ConnectionRow: React.FC<{ row: ConnRow; now: number; onClose: () => void }> = ({ row, now, onClose }) => {
  const tone = connTone(row.chains);
  const route = routePath(row.chains);
  const meta = `${row.network.toUpperCase() || "TCP"} · ${ruleText(row)} · ${route}`;
  return (
    <div className="flex h-[58px] items-center gap-3.5 px-4">
      <StatusDot tone={TONE_DOT[tone]} />
      <div className="flex min-w-0 flex-1 flex-col gap-[4px]">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-mono-num text-[13px] text-zinc-100" title={`${row.host}:${row.port}`}>
            {row.host || "未知目标"}
            <span className="text-zinc-500">:{row.port}</span>
          </span>
          {row.process && (
            <span data-tip-overflow="" className="max-w-[140px] shrink-0 truncate text-[11.5px] text-zinc-500">
              {row.process}
            </span>
          )}
        </div>
        <span className="truncate text-[11.5px] text-zinc-500" title={meta}>
          {meta}
        </span>
      </div>
      <div className="flex w-[84px] shrink-0 flex-col items-end font-mono-num text-[11.5px]">
        <span className="whitespace-nowrap text-zinc-200">↓ {rateText(row.downBps)}</span>
        <span className="whitespace-nowrap text-zinc-500">↑ {rateText(row.upBps)}</span>
      </div>
      <div className="flex w-[68px] shrink-0 flex-col items-end font-mono-num text-[11.5px] text-zinc-400">
        <span className="whitespace-nowrap">{formatBytes(row.download)}</span>
        <span className="whitespace-nowrap text-zinc-500">{formatBytes(row.upload)}</span>
      </div>
      <span className="w-[48px] shrink-0 whitespace-nowrap text-right font-mono-num text-[12px] text-zinc-400">
        {row.startMs > 0 ? formatDuration(now - row.startMs) : "--"}
      </span>
      <button
        type="button"
        aria-label={`断开 ${row.host || "未知目标"}:${row.port} ${row.process}`}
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
    <div className="grid shrink-0 grid-cols-4 gap-3">
      <Stat label="活动连接" value={stats ? stats.total : "—"} active={tone === null} onClick={() => onPick(null)} />
      <Stat label="代理连接" value={stats ? stats.proxy : "—"} active={tone === "proxy"} onClick={() => onPick("proxy")} />
      <Stat label="直连" value={stats ? stats.direct : "—"} active={tone === "direct"} onClick={() => onPick("direct")} />
      <Stat label="拦截" value={stats ? stats.reject : "—"} active={tone === "reject"} onClick={() => onPick("reject")} />
    </div>
  );
}

const ConnectionsPane: React.FC<{ pane: ActivityPane; onPane: (p: ActivityPane) => void; onToast: (msg: string) => void }> = ({ pane, onPane, onToast }) => {
  const { rows, error, loaded, close, closeAll } = useConnections();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ConnSort>("recent");
  const [tone, setTone] = useState<ConnTone | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [closing, setClosing] = useState(false);
  const [process, setProcess] = useState<string | null>(null);
  const grouped = pane === "processes";
  const stats = useMemo(() => summarizeConnections(rows), [rows]);
  const matches = useMemo(() => filterConnections(rows, query, tone), [rows, query, tone]);
  const visible = useMemo(() => {
    if (grouped) return [];
    return sortConnections(process === null ? matches : matches.filter((row) => row.process.trim() === process), sort);
  }, [matches, process, sort, grouped]);
  const apps = useMemo(() => (grouped ? sortConnections(groupByProcess(matches), sort) : []), [matches, grouped, sort]);
  const count = grouped ? apps.length : visible.length;
  const listKey = JSON.stringify([pane, query, tone, sort, process]);
  const ready = loaded && !error;
  const now = Date.now();
  const pick = (next: ConnTone | null) => setTone((t) => (t === next ? null : next));
  const fail = (e: unknown) => onToast(typeof e === "string" ? e : "断开失败");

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
        placeholder="搜索域名、规则、节点或进程"
      >
        <SegmentedControl label="连接排序" size="sm" value={sort} options={SORTS} onChange={setSort} />
        <PillButton
          icon={<Unplug className="h-3.5 w-3.5 text-rose-300" />}
          title="断开内核的所有连接，包括当前筛选之外的连接"
          disabled={rows.length === 0 || closing}
          onClick={() => setConfirm(true)}
        >
          {closing ? "断开中" : "全部断开"}
        </PillButton>
      </PaneHeader>

      <ConnectionStats stats={ready ? stats : null} tone={tone} onPick={pick} />
      <div className="flex shrink-0 items-center gap-2 px-1 text-[12px] text-zinc-400">
        {ready && <span className="shrink-0">{grouped ? `${count} 个应用 · ${matches.length} 条连接` : `${count} 条连接`}</span>}
        {process !== null && (
          <button type="button" className="lg-glass-pill flex min-w-0 items-center gap-1 px-2 py-1" onClick={() => setProcess(null)}>
            <span className="truncate">{process || "未知应用"}</span>
            <X size={13} />
          </button>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1 font-mono-num" title="所有活动连接的下载和上传速率">
          <ArrowDown size={13} className="text-emerald-400" aria-hidden />
          <span className="sr-only">下载</span>
          {ready ? rateText(stats.downBps) : "—"}
          <ArrowUp size={13} className="ml-2 text-sky-400" aria-hidden />
          <span className="sr-only">上传</span>
          {ready ? rateText(stats.upBps) : "—"}
        </span>
      </div>

      <ConfirmModal
        open={confirm}
        title="断开全部连接？"
        danger
        confirmLabel="全部断开"
        onClose={() => setConfirm(false)}
        message="这会断开内核的所有连接，包括筛选结果之外的连接。下载、通话和远程会话可能中断。"
        onConfirm={() => {
          if (closing) return;
          setConfirm(false);
          setClosing(true);
          void closeAll()
            .then(() => onToast("已断开全部连接"), fail)
            .finally(() => setClosing(false));
        }}
      />

      <div className="ui-group flex min-h-[140px] flex-1 flex-col">
        {error ? (
          <Empty title="暂时无法读取连接" hint="请检查代理是否已开启，稍后会自动重试" />
        ) : !loaded ? (
          <Empty title="正在读取连接…" />
        ) : count === 0 ? (
          <Empty title={rows.length === 0 ? "暂无活动连接" : "没有符合条件的连接"} />
        ) : grouped ? (
          <ActivityList key={listKey} rows={apps}>
            {(group) => (
              <button
                key={group.id}
                type="button"
                className="flex h-[58px] w-full items-center gap-4 px-4 text-left hover:bg-hover"
                onClick={() => {
                  setProcess(group.id);
                  onPane("conns");
                }}
              >
                <span className="flex min-w-0 flex-1 flex-col gap-[4px]">
                  <span data-tip-overflow="" className="truncate text-[13px] font-semibold">
                    {group.id || "未知应用"}
                  </span>
                  <span className="truncate text-[11.5px] text-zinc-400">
                    {group.count} 条连接 · 代理 {group.proxy} · 直连 {group.direct}
                    {group.count > group.proxy + group.direct && ` · 拦截 ${group.count - group.proxy - group.direct}`}
                  </span>
                </span>
                <span className="w-[100px] shrink-0 text-right font-mono-num text-[12px] text-zinc-300">↓ {rateText(group.downBps)}</span>
                <span className="w-[100px] shrink-0 text-right font-mono-num text-[12px] text-zinc-300">↑ {rateText(group.upBps)}</span>
                <span className="w-[84px] shrink-0 text-right font-mono-num text-[12px] text-zinc-400">{formatBytes(group.download + group.upload)}</span>
                <ChevronRight size={15} className="shrink-0 text-zinc-400" />
              </button>
            )}
          </ActivityList>
        ) : (
          <ActivityList key={listKey} rows={visible}>
            {(r) => <ConnectionRow key={r.id} row={r} now={now} onClose={() => void close(r.id).catch(fail)} />}
          </ActivityList>
        )}
      </div>
    </>
  );
};

export const ActivityPanel: React.FC<{ onToast: (msg: string) => void }> = ({ onToast }) => {
  const [pane, setPane] = useState<ActivityPane>("conns");
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-[var(--stack-gap)] pb-1">
      {pane !== "logs" ? <ConnectionsPane pane={pane} onPane={setPane} onToast={onToast} /> : <KernelLogPane pane={pane} onPane={setPane} />}
    </div>
  );
};
