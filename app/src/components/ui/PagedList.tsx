import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { pageForIndex, pageRange } from "../../lib/pagination";
import { IconButton } from "./Primitives";

interface PagedListProps<T> {
  rows: readonly T[];
  children: (row: T, indexInPage: number) => ReactNode;
  divided?: boolean;
  revealIndex?: number;
}

/** 筛选条件作 key，轮询保留位置，结果缩减时回到最后一页。选择状态由外层按原始记录维护。 */
export function PagedList<T>({ rows, children, divided = true, revealIndex = -1 }: PagedListProps<T>) {
  const list = useRef<HTMLDivElement>(null);
  const [requested, setPage] = useState(() => pageForIndex(revealIndex));
  const { page, last, start, end } = pageRange(rows.length, requested);
  useEffect(() => {
    if (page !== requested) setPage(page);
  }, [page, requested]);

  useLayoutEffect(() => {
    const container = list.current;
    if (!container || revealIndex < start || revealIndex >= end) return;
    const row = container.children.item(revealIndex - start);
    if (!row) return;
    const bounds = row.getBoundingClientRect();
    container.scrollTop += bounds.top - container.getBoundingClientRect().top - (container.clientHeight - bounds.height) / 2;
  }, [revealIndex, start, end]);

  return (
    <>
      <div ref={list} key={page} className={divided ? "min-h-0 flex-1 divide-y divide-hairline overflow-y-auto" : "min-h-0 overflow-y-auto"}>
        {rows.slice(start, end).map(children)}
      </div>
      {last > 0 && (
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-hairline px-3 py-1.5">
          <span className="mr-auto font-mono-num text-[12px] text-zinc-400">
            {start + 1}–{end} / {rows.length}
          </span>
          {last > 2 && <IconButton label="首页" disabled={page === 0} onClick={() => setPage(0)} icon={<ChevronsLeft size={15} />} />}
          <IconButton label="上一页" disabled={page === 0} onClick={() => setPage(page - 1)} icon={<ChevronLeft size={15} />} />
          <IconButton label="下一页" disabled={page === last} onClick={() => setPage(page + 1)} icon={<ChevronRight size={15} />} />
          {last > 2 && <IconButton label="末页" disabled={page === last} onClick={() => setPage(last)} icon={<ChevronsRight size={15} />} />}
        </div>
      )}
    </>
  );
}
