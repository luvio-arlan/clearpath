import React, { useMemo, useState } from "react";
import { Eraser, Pause, Play, ScrollText } from "lucide-react";
import { SegmentedControl } from "../ui/Controls";
import { IconButton } from "../ui/Primitives";
import { filterLogs, formatClock } from "../../lib/activity";
import { stripPictos } from "../../lib/display";
import { useKernelLogs } from "../../hooks/useActivity";
import { ActivityList } from "./ActivityList";
import type { KernelLogEntry, KernelLogLevel } from "../../types/activity";
import { PaneHeader, type ActivityPane } from "./PaneHeader";

const LEVELS = [
  { id: "debug", label: "调试", title: "显示全部，含调试日志" },
  { id: "info", label: "信息", title: "信息及以上" },
  { id: "warning", label: "警告", title: "警告及以上" },
  { id: "error", label: "错误", title: "仅错误" },
] as const;

const LEVEL_STYLE: Record<KernelLogLevel, string> = {
  debug: "bg-fill text-zinc-400",
  info: "bg-sky-500/12 text-sky-300",
  warning: "bg-amber-500/12 text-amber-300",
  error: "bg-rose-500/12 text-rose-300",
};
const LEVEL_NAME: Record<KernelLogLevel, string> = { debug: "调试", info: "信息", warning: "警告", error: "错误" };

const LogRow = React.memo(function LogRow({ entry: e }: { entry: KernelLogEntry }) {
  const text = stripPictos(e.message);
  return (
    <div className="log-row flex h-[34px] items-center gap-3.5 px-4">
      <span className="w-[58px] shrink-0 font-mono-num text-[11.5px] text-zinc-500">{formatClock(e.ts)}</span>
      <span
        className={`inline-flex h-5 w-[38px] shrink-0 items-center justify-center whitespace-nowrap rounded-md text-[11px] font-medium ${LEVEL_STYLE[e.level]}`}
      >
        {LEVEL_NAME[e.level]}
      </span>
      <span className="min-w-0 flex-1 truncate font-mono-num text-[12px] text-zinc-300" title={text}>
        {text}
      </span>
    </div>
  );
});

export const KernelLogPane: React.FC<{ pane: ActivityPane; onPane: (p: ActivityPane) => void }> = ({ pane, onPane }) => {
  const [level, setLevel] = useState<KernelLogLevel>("info");
  const [query, setQuery] = useState("");
  const { entries, connected, paused, togglePause, clear } = useKernelLogs(level);
  const visible = useMemo(() => filterLogs(entries, query, level).reverse(), [entries, query, level]);

  return (
    <>
      <PaneHeader pane={pane} onPane={onPane} query={query} onQuery={setQuery} placeholder="搜索日志内容">
        <SegmentedControl label="日志级别" size="sm" value={level} options={LEVELS} onChange={setLevel} />
        <IconButton
          label={paused ? "继续滚动" : "暂停滚动"}
          onClick={togglePause}
          icon={paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
        />
        <IconButton label="清空日志" onClick={clear} disabled={entries.length === 0} icon={<Eraser className="h-3.5 w-3.5" />} />
      </PaneHeader>

      <div className="ui-group flex min-h-[140px] flex-1 flex-col">
        {(paused || (!connected && entries.length > 0)) && (
          <div role="status" className="flex h-9 shrink-0 items-center px-3.5 text-[12px] text-amber-300">
            <span className="truncate">{!connected ? `${paused ? "已暂停 · " : ""}日志流未连接，正在重试` : "已暂停 · 新日志仍在后台收集，继续后显示"}</span>
          </div>
        )}
        {visible.length === 0 ? (
          <div className="flex min-h-[120px] flex-1 flex-col items-center justify-center gap-2 text-center">
            <ScrollText className="h-6 w-6 text-zinc-500" strokeWidth={1.6} />
            <span className="text-[13px] text-zinc-300">{!connected ? "正在连接内核日志…" : entries.length > 0 ? "没有符合条件的日志" : "暂无日志"}</span>
            <span className="text-[12px] text-zinc-500">{connected ? "链接、IP 与本机路径已自动脱敏" : "开启代理后，内核日志会实时出现在这里"}</span>
          </div>
        ) : (
          <ActivityList key={JSON.stringify([query, level])} rows={visible}>
            {(e) => <LogRow key={e.seq} entry={e} />}
          </ActivityList>
        )}
      </div>
    </>
  );
};
