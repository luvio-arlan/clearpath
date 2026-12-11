import React, { useMemo, useState } from "react";
import { Cable, Unplug, X } from "lucide-react";
import { SegmentedControl } from "../ui/Controls";
import { PillButton, StatusDot, type Tone } from "../ui/Primitives";
import { formatBytes, formatSpeedInline } from "../../lib/format";
import {
  connTone,
  filterConnections,
  formatDuration,
  routePath,
  ruleText,
  sortConnections,
  summarizeConnections,
  type ConnRow,
  type ConnSort,
  type ConnTone,
} from "../../lib/activity";
import { useConnections } from "../../hooks/useActivity";
import { KernelLogPane } from "./KernelLogPane";
import { PaneHeader, type ActivityPane } from "./PaneHeader";

const SORTS = [
  { id: "recent", label: "最新" },
  { id: "speed", label: "速率" },
  { id: "traffic", label: "流量" },
] as const;

const ROW_LIMIT = 300;
const TONE_DOT: Record<ConnTone, Tone> = { proxy: "sky", direct: "emerald", reject: "zinc" };

const Stat: React.FC<{ label: string; value: React.ReactNode; sub?: string; active?: boolean; onClick?: () => void }> = ({ label, value, sub, active, onClick }) => {
  const body = (
    <>
      <span className="truncate text-[11px] text-zinc-500">{label}</span>
      <span className="truncate font-mono-num text-[17px] font-semibold leading-6 text-zinc-50">{value}</span>
      {sub !== undefined && <span className="truncate font-mono-num text-[11px] text-zinc-500">{sub}</span>}
    </>
  );
  const cls = "glass-card flex h-[66px] min-w-0 flex-col justify-center rounded-2xl px-3.5 text-left";
  return onClick ? (
    <button type="button" aria-pressed={active} onClick={onClick} className={`${cls} glass-card-hover transition ${active ? "outline outline-[1.5px] -outline-offset-[1.5px] outline-sky-500/60" : ""}`}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
};

const ConnectionRow: React.FC<{ row: ConnRow; now: number; onClose: () => void }> = ({ row, now, onClose }) => {
  const tone = connTone(row.chains);
  const route = routePath(row.chains);
  const meta = `${row.network.toUpperCase() || "TCP"} · ${ruleText(row)} · ${route}`;
  return (
    <div className="flex h-[52px] items-center gap-3 px-3.5">
      <StatusDot tone={TONE_DOT[tone]} />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-mono-num text-[13px] text-zinc-100" title={`${row.host}:${row.port}`}>
            {row.host || "未知目标"}
            <span className="text-zinc-500">:{row.port}</span>
          </span>
          {row.process && <span className="max-w-[140px] shrink-0 truncate text-[11.5px] text-zinc-500">{row.process}</span>}
        </div>
        <span className="truncate text-[11.5px] text-zinc-500" title={meta}>
          {meta}
        </span>
      </div>
      <div className="flex w-[84px] shrink-0 flex-col items-end font-mono-num text-[11.5px]">
        <span className="whitespace-nowrap text-zinc-200">↓ {formatSpeedInline(row.downBps)}</span>
        <span className="whitespace-nowrap text-zinc-500">↑ {formatSpeedInline(row.upBps)}</span>
      </div>
      <div className="flex w-[68px] shrink-0 flex-col items-end font-mono-num text-[11.5px] text-zinc-400">
        <span className="whitespace-nowrap">{formatBytes(row.download)}</span>
        <span className="whitespace-nowrap text-zinc-500">{formatBytes(row.upload)}</span>
      </div>
      <span className="w-[48px] shrink-0 whitespace-nowrap text-right font-mono-num text-[12px] text-zinc-400">{row.startMs > 0 ? formatDuration(now - row.startMs) : "--"}</span>
      <button
        type="button"
        aria-label={`断开 ${row.host}`}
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

const ConnectionsPane: React.FC<{ pane: ActivityPane; onPane: (p: ActivityPane) => void; onToast: (msg: string) => void }> = ({ pane, onPane, onToast }) => {
  const { rows, error, loaded, close, closeAll } = useConnections();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ConnSort>("recent");
  const [tone, setTone] = useState<ConnTone | null>(null);
  const stats = useMemo(() => summarizeConnections(rows), [rows]);
  const visible = useMemo(() => sortConnections(filterConnections(rows, query, tone), sort), [rows, query, tone, sort]);
  const now = Date.now();
  const pick = (next: ConnTone | null) => setTone((t) => (t === next ? null : next));
  const fail = (e: unknown) => onToast(typeof e === "string" ? e : "断开失败");

  return (
    <>
      <PaneHeader pane={pane} onPane={onPane} query={query} onQuery={setQuery} placeholder="搜索域名、规则、节点或进程">
        <SegmentedControl label="连接排序" size="sm" value={sort} options={SORTS} onChange={setSort} />
        <PillButton
          icon={<Unplug className="h-3.5 w-3.5 text-rose-300" />}
          title="断开当前全部连接，应用会自动重连"
          disabled={rows.length === 0}
          onClick={() => void closeAll().then(() => onToast(`已断开 ${rows.length} 条连接`), fail)}
        >
          全部断开
        </PillButton>
      </PaneHeader>

      <div className="grid shrink-0 grid-cols-4 gap-2">
        <Stat label="活动连接" value={stats.total} sub={stats.reject > 0 ? `含拦截 ${stats.reject}` : "全部"} active={tone === null} onClick={() => setTone(null)} />
        <Stat label="走代理" value={stats.proxy} sub="点按筛选" active={tone === "proxy"} onClick={() => pick("proxy")} />
        <Stat label="直连" value={stats.direct} sub="点按筛选" active={tone === "direct"} onClick={() => pick("direct")} />
        <Stat label="实时下行" value={formatSpeedInline(stats.downBps)} sub={`上行 ${formatSpeedInline(stats.upBps)}`} />
      </div>

      <div className="ui-group flex min-h-[140px] flex-1 flex-col">
        {error ? (
          <Empty title="代理内核未连接" hint="开启代理后，这里实时列出每条连接" />
        ) : !loaded ? (
          <Empty title="正在读取连接…" />
        ) : visible.length === 0 ? (
          <Empty title={rows.length === 0 ? "暂无活动连接" : "没有符合条件的连接"} />
        ) : (
          <div className="min-h-0 flex-1 divide-y divide-hairline overflow-y-auto">
            {visible.slice(0, ROW_LIMIT).map((r) => (
              <ConnectionRow key={r.id} row={r} now={now} onClose={() => void close(r.id).catch(fail)} />
            ))}
            {visible.length > ROW_LIMIT && <div className="px-3.5 py-3 text-center text-[12px] text-zinc-500">仅显示前 {ROW_LIMIT} 条，输入关键词定位</div>}
          </div>
        )}
      </div>
    </>
  );
};

export const ActivityPanel: React.FC<{ onToast: (msg: string) => void }> = ({ onToast }) => {
  const [pane, setPane] = useState<ActivityPane>("conns");
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 pb-1">
      {pane === "conns" ? <ConnectionsPane pane={pane} onPane={setPane} onToast={onToast} /> : <KernelLogPane pane={pane} onPane={setPane} />}
    </div>
  );
};
