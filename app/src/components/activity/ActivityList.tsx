import { useEffect, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { activityPage } from "../../lib/activity";
import { IconButton } from "../ui/Primitives";

/** 连接、应用和日志共用分页。外层按筛选条件设 key，轮询时保留位置，数据缩减时回到最后一页。 */
export function ActivityList<T>({ rows, children }: { rows: readonly T[]; children: (row: T) => ReactNode }) {
  const [requested, setPage] = useState(0);
  const { page, start, end } = activityPage(rows.length, requested);
  useEffect(() => {
    if (page !== requested) setPage(page);
  }, [page, requested]);

  return (
    <>
      <div key={page} className="min-h-0 flex-1 divide-y divide-hairline overflow-y-auto">
        {rows.slice(start, end).map(children)}
      </div>
      {(start > 0 || end < rows.length) && (
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-hairline px-3 py-1.5">
          <span className="mr-auto font-mono-num text-[12px] text-zinc-400">
            {start + 1}–{end} / {rows.length}
          </span>
          <IconButton label="上一页" disabled={start === 0} onClick={() => setPage(page - 1)} icon={<ChevronLeft size={15} />} />
          <IconButton label="下一页" disabled={end === rows.length} onClick={() => setPage(page + 1)} icon={<ChevronRight size={15} />} />
        </div>
      )}
    </>
  );
}
