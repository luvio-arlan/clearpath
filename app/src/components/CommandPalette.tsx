import { isImeKey } from "../lib/shortcuts";
import type React from "react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDownCircle, Contrast, Minimize2, Radar, Search, X, type LucideIcon } from "lucide-react";
import { AnimatedModal } from "./AnimatedModal";
import { ALL_ITEMS } from "./navigation";
import { movePaletteCursor, rankCommands, type PaletteAction } from "../lib/commands";

const icons = new Map<string, LucideIcon>([
  ...ALL_ITEMS.map(({ id, icon }) => [id, icon] as const),
  ["action:theme", Contrast],
  ["action:probe", Radar],
  ["action:update", ArrowDownCircle],
  ["action:collapse", Minimize2],
]);

interface CommandPaletteProps {
  open: boolean;
  actions: readonly PaletteAction[];
  onClose: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({ open, actions, onClose }) => {
  const listId = useId();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const results = useMemo(() => rankCommands(actions, query), [actions, query]);
  const active = results.length > 0 ? Math.min(cursor, results.length - 1) : -1;

  useLayoutEffect(() => {
    if (!open) return;
    setQuery("");
    setCursor(0);
  }, [open]);

  // 输入后即使选中项仍为第 0 行，也要将滚动位置归零。避免滚轮停在末尾时回车执行屏外命令。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 新查询重置列表滚动位置
  useLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [query, open]);

  useLayoutEffect(() => {
    if (!open || active < 0) return;
    listRef.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const run = (action: PaletteAction | undefined) => {
    if (!open || !action) return;
    onClose();
    action.run();
  };

  return (
    <AnimatedModal open={open} onClose={onClose} aria-label="命令面板" panelClassName="command-palette max-w-[530px] !p-0 !overflow-hidden">
      <div className="flex h-[54px] items-center gap-3 border-b border-hairline px-4">
        <Search aria-hidden size={17} className="shrink-0 text-[var(--ink-muted)]" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="搜索页面与操作"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(0);
          }}
          onKeyDown={(e) => {
            if (isImeKey(e.nativeEvent) || e.altKey || e.metaKey || e.ctrlKey) return;
            if (e.key === "Enter") {
              e.preventDefault();
              if (!e.repeat) run(results[active]);
              return;
            }
            const next = movePaletteCursor(e.key, active, results.length);
            if (next == null) return;
            e.preventDefault();
            setCursor(next);
          }}
          placeholder="搜索页面或操作…"
          className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
        />
        {query && (
          <button
            type="button"
            aria-label="清空搜索"
            onClick={() => {
              setQuery("");
              setCursor(0);
              inputRef.current?.focus();
            }}
            className="rounded-full p-1 text-[var(--ink-muted)] hover:bg-hover"
          >
            <X size={15} aria-hidden />
          </button>
        )}
        <button
          type="button"
          aria-label="关闭命令面板"
          onClick={onClose}
          className="rounded-md bg-fill px-2 py-1 text-[12px] text-[var(--ink-muted)] hover:bg-hover"
        >
          Esc
        </button>
      </div>
      <div ref={listRef} id={listId} role="listbox" aria-label="命令列表" className="max-h-[316px] overflow-y-auto overscroll-contain p-[6px]">
        {results.length === 0 ? (
          <div role="presentation" className="grid h-[76px] place-items-center text-[13px] text-[var(--ink-muted)]">
            没有匹配的命令，试试「线路」或「备份」
          </div>
        ) : (
          results.map((action, index) => {
            const Icon = icons.get(action.id) ?? Search;
            return (
              <button
                key={action.id}
                id={`${listId}-${index}`}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={index === active}
                onMouseMove={() => index !== active && setCursor(index)}
                onClick={() => run(action)}
                className={`flex h-[38px] w-full items-center gap-3 rounded-[10px] px-3 text-left text-[13px] transition-colors duration-[var(--motion-hover)] ${
                  index === active ? "bg-[var(--nav-sel)] text-[var(--ink-primary)]" : "text-[var(--ink-secondary)]"
                }`}
              >
                <Icon size={16} aria-hidden />
                <span className="min-w-0 flex-1 truncate font-medium">{action.title}</span>
                <span className="text-[12px] text-[var(--ink-muted)]">{action.hint ?? action.group}</span>
                <span className="w-8 text-right font-mono-num text-[12px] text-[var(--ink-secondary)]">{action.shortcut && <kbd>{action.shortcut}</kbd>}</span>
              </button>
            );
          })
        )}
      </div>
      <div className="flex h-[38px] items-center gap-4 border-t border-hairline px-4 text-[12px] text-[var(--ink-muted)]">
        <span role="status" className="mr-auto tabular-nums">
          {results.length} 项{query ? "匹配" : "命令"}
        </span>
        {active >= 0 && (
          <>
            <span>
              <kbd>↑ ↓</kbd> 选择
            </span>
            <span>
              <kbd>↵</kbd> {results[active]?.group === "操作" ? "执行" : "打开"}
            </span>
          </>
        )}
      </div>
    </AnimatedModal>
  );
};
