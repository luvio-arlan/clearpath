import type React from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AnimatedModal } from "./AnimatedModal";
import { movePaletteCursor, rankCommands, type PaletteAction } from "../lib/commands";

const SearchGlyph: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.3-4.3" />
  </svg>
);

interface CommandPaletteProps {
  open: boolean;
  actions: readonly PaletteAction[];
  onClose: () => void;
}

/** ⌘K 快速跳转与操作：只检索静态命令，不访问网络；结果保持分组显示顺序。 */
export const CommandPalette: React.FC<CommandPaletteProps> = ({ open, actions, onClose }) => {
  const listId = useId();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  const results = useMemo(() => rankCommands(actions, query), [actions, query]);
  const active = results.length > 0 ? Math.min(cursor, results.length - 1) : -1;

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setCursor(0);
  }, [open]);

  useEffect(() => {
    if (!open || active < 0) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const run = (action: PaletteAction | undefined) => {
    if (!action) return;
    onClose();
    action.run();
  };

  return (
    <AnimatedModal open={open} onClose={onClose} aria-label="命令面板" panelClassName="max-w-[520px] !p-0 !overflow-hidden">
      <div className="flex items-center gap-2.5 border-b border-hairline px-4">
        <SearchGlyph className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" />
        <input
          type="text"
          role="combobox"
          aria-label="搜索页面与操作"
          aria-expanded="true"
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
            if (e.nativeEvent.isComposing || e.altKey || e.metaKey || e.ctrlKey) return;
            if (e.key === "Enter") {
              e.preventDefault();
              run(results[active]);
              return;
            }
            const next = movePaletteCursor(e.key, active, results.length);
            if (next == null) return;
            e.preventDefault();
            setCursor(next);
          }}
          placeholder="搜索页面或操作…"
          className="h-12 min-w-0 flex-1 bg-transparent text-[14px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
        />
        <kbd className="hidden shrink-0 rounded-md bg-fill px-1.5 py-0.5 font-mono-num text-[11px] text-[var(--ink-muted)] sm:inline-flex">Esc</kbd>
      </div>

      <div ref={listRef} id={listId} role="listbox" aria-label="命令列表" className="max-h-[336px] min-h-[64px] overflow-y-auto p-1.5">
        {results.length === 0 ? (
          <div className="grid h-[64px] place-items-center text-[12.5px] text-[var(--ink-muted)]">没有匹配的命令</div>
        ) : (
          results.map((action, index) => (
            <button
              key={action.id}
              id={`${listId}-${index}`}
              data-index={index}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={index === active}
              onMouseMove={() => index !== active && setCursor(index)}
              onClick={() => run(action)}
              className={`flex h-9 w-full items-center gap-3 rounded-[9px] px-2.5 text-left text-[13px] transition-colors ${
                index === active ? "bg-[var(--nav-sel)] text-[var(--ink-primary)]" : "text-[var(--ink-secondary)]"
              }`}
            >
              <span className="w-[42px] shrink-0 text-[11px] text-[var(--ink-muted)]">{action.group}</span>
              <span className="min-w-0 flex-1 truncate font-medium">{action.title}</span>
              {action.hint && <span className="shrink-0 text-[11.5px] text-[var(--ink-muted)]">{action.hint}</span>}
            </button>
          ))
        )}
      </div>
    </AnimatedModal>
  );
};
