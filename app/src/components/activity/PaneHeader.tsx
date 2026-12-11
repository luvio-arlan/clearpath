import React from "react";
import { Search } from "lucide-react";
import { SegmentedControl } from "../ui/Controls";

export type ActivityPane = "conns" | "logs";

const PANES = [
  { id: "conns", label: "连接" },
  { id: "logs", label: "日志" },
] as const;

export const PaneHeader: React.FC<{
  pane: ActivityPane;
  onPane: (p: ActivityPane) => void;
  query: string;
  onQuery: (q: string) => void;
  placeholder: string;
  children?: React.ReactNode;
}> = ({ pane, onPane, query, onQuery, placeholder, children }) => (
  <div className="flex h-9 shrink-0 items-center gap-2">
    <SegmentedControl label="连接与日志" value={pane} options={PANES} onChange={onPane} />
    <label className="relative min-w-[140px] flex-1">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
      <input
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="ui-field !h-9 w-full !rounded-xl text-[13px]"
        style={{ paddingLeft: 32 }}
      />
    </label>
    {children}
  </div>
);
