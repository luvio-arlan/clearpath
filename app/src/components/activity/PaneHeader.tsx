import { useEffect, useRef, type FC, type ReactNode } from "react";
import { Search } from "lucide-react";
import { hasOpenOverlay, isImeKey, isTypingTarget } from "../../lib/shortcuts";
import { SegmentedControl } from "../ui/Controls";

export type ActivityPane = "conns" | "processes" | "logs" | "inspect";

const PANES = [
  { id: "conns", label: "连接" },
  { id: "processes", label: "按应用" },
  { id: "logs", label: "日志" },
  { id: "inspect", label: "请求" },
] as const;

export const PaneHeader: FC<{
  pane: ActivityPane;
  onPane: (p: ActivityPane) => void;
  query: string;
  onQuery: (q: string) => void;
  placeholder: string;
  children?: ReactNode;
}> = ({ pane, onPane, query, onQuery, placeholder, children }) => {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "f") return;
      const input = field.current;
      if (!input || event.defaultPrevented || isImeKey(event) || hasOpenOverlay(document)) return;
      if (event.target !== input && isTypingTarget(event.target)) return;
      event.preventDefault();
      input.focus();
      input.select();
    };
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, []);
  return (
    <div className="activity-toolbar flex h-[34px] shrink-0 items-center gap-3">
      <SegmentedControl label="连接与日志" size="sm" value={pane} options={PANES} onChange={onPane} />
      <label className="group relative min-w-[140px] flex-1">
        <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
        <input
          ref={field}
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape" || isImeKey(e.nativeEvent) || !query) return;
            e.preventDefault();
            e.stopPropagation();
            onQuery("");
          }}
          placeholder={placeholder}
          aria-label={placeholder}
          aria-keyshortcuts="Meta+F Control+F"
          title="空格分隔多个关键词，Esc 清空搜索"
          className="ui-field w-full text-[13px]"
          style={{ paddingLeft: 32, paddingRight: query ? 10 : 42 }}
        />
        {!query && (
          <kbd
            aria-hidden
            className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-hairline px-1 font-sans text-[11px] text-zinc-500 group-focus-within:hidden"
          >
            ⌘F
          </kbd>
        )}
      </label>
      {children}
    </div>
  );
};
