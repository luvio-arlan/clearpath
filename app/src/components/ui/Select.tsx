import { isImeKey } from "../../lib/shortcuts";
import type { FloatingPlacement } from "../../lib/floating";
import type React from "react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { OPTION_HEIGHT, menuIndices, nextEnabled, optionRows, resolveActive } from "../../lib/select";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";
import { useAnimatedPresence } from "../AnimatedModal";
import { useAnchoredPosition } from "../../hooks/useAnchoredPosition";

interface SelectOption<T extends string = string> {
  value: T;
  label: React.ReactNode;
  /** 触发框里显示的纯文本；缺省用 label。 */
  text?: string;
  hint?: React.ReactNode;
  leading?: React.ReactNode;
  disabled?: boolean;
}

type Size = "sm" | "md" | "lg";

const TRIGGER: Record<Size, string> = {
  sm: "h-7 gap-1.5 rounded-lg pl-2.5 pr-2 text-[12px]",
  md: "h-9 gap-2 rounded-[10px] pl-3 pr-2.5 text-[12.5px]",
  lg: "h-10 gap-2 rounded-xl pl-3.5 pr-3 text-[13.5px]",
};
const SEARCH_HEIGHT = 40;
const PAD = 5;

// Keep the filter at the trigger while the result list grows and shrinks.
function menuStyle(place: FloatingPlacement, canSearch: boolean, contentHeight: number): React.CSSProperties {
  const above = canSearch && place.side === "top";
  return {
    top: place.top + (above ? Math.max(0, place.maxHeight - contentHeight) : 0),
    left: place.left,
    width: place.width,
    maxHeight: place.maxHeight,
    padding: PAD,
    display: "flex",
    flexDirection: above ? "column-reverse" : "column",
  };
}

interface SelectProps<T extends string> {
  value: T;
  options: ReadonlyArray<SelectOption<T>>;
  onChange: (value: T) => void;
  placeholder?: string;
  size?: Size;
  className?: string;
  menuMinWidth?: number;
  searchable?: boolean;
  prefix?: React.ReactNode;
  disabled?: boolean;
  /** 传入后，已选中时菜单顶部多一项「清除选择」。 */
  onClear?: () => void;
  "aria-label": string;
}

export function Select<T extends string>({
  value,
  options,
  onChange,
  placeholder = "请选择",
  size = "md",
  className = "",
  menuMinWidth = 180,
  searchable = false,
  prefix,
  disabled,
  onClear,
  "aria-label": ariaLabel,
}: SelectProps<T>) {
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const { mounted, phase } = useAnimatedPresence(open, 140);
  const selectedIdx = options.findIndex((o) => o.value === value);
  const selected = selectedIdx >= 0 ? options[selectedIdx] : null;
  const hasClear = Boolean(onClear && selected);

  const canSearch = searchable && options.length > 12;
  const [query, setQuery] = useState("");
  const [scrollTop, setScrollTop] = useState(0);
  const filter = canSearch ? query : "";
  const listRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const followKey = useRef(true);
  const rows = useMemo(() => (mounted ? optionRows(options, hasClear, filter) : []), [mounted, options, hasClear, filter]);
  const active = resolveActive(rows, activeKey, filter.trim() ? -1 : selectedIdx);
  const extra = PAD * 2 + (canSearch ? SEARCH_HEIGHT : 0);
  const contentHeight = Math.max(1, rows.length) * OPTION_HEIGHT + extra;
  const place = useAnchoredPosition(triggerRef.current, mounted, {
    minWidth: menuMinWidth,
    maxHeight: 320,
    contentHeight: canSearch ? 320 : contentHeight,
  });
  const visible = open && place !== null;
  const listHeight = Math.max(0, (place?.maxHeight ?? 320) - extra);

  const show = () => {
    if (disabled) return;
    triggerRef.current?.focus();
    followKey.current = true;
    setQuery("");
    setActiveKey(null);
    setScrollTop(0);
    setOpen(true);
  };
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus({ preventScroll: true });
  };
  const commit = (index: number) => {
    const row = rows[index];
    if (!row || row.disabled) return;
    if (row.optionIndex === -1) onClear?.();
    else {
      const opt = options[row.optionIndex];
      if (!opt || opt.disabled) return;
      if (opt.value !== value) onChange(opt.value);
    }
    close();
  };
  const search = (text: string) => {
    followKey.current = true;
    setQuery(text);
    setActiveKey(null);
    if (listRef.current) listRef.current.scrollTop = 0;
    setScrollTop(0);
  };
  useLayoutEffect(() => {
    if (visible && canSearch) fieldRef.current?.focus({ preventScroll: true });
  }, [visible, canSearch]);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!visible || !list || active < 0 || !followKey.current || listHeight <= 0) return;
    const y = active * OPTION_HEIGHT;
    if (y < list.scrollTop) list.scrollTop = y;
    else if (y + OPTION_HEIGHT > list.scrollTop + list.clientHeight) list.scrollTop = y + OPTION_HEIGHT - list.clientHeight;
    setScrollTop(list.scrollTop);
  }, [visible, active, listHeight]);

  const handleKey = (event: KeyboardEvent) => {
    if (isImeKey(event)) return;
    const key = event.key;
    const editing = event.target === fieldRef.current;
    if (key === "Tab") {
      close(editing);
      return;
    }
    if (key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (filter) search("");
      else close();
      return;
    }
    if (key === "Enter" || (!editing && key === " ")) {
      event.preventDefault();
      event.stopPropagation();
      commit(active);
      return;
    }
    if (editing && filter && (key === "Home" || key === "End")) return;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    followKey.current = true;
    const from = key === "Home" || key === "End" ? -1 : active;
    const next = nextEnabled(rows, from, key === "ArrowDown" || key === "Home" ? 1 : -1);
    setActiveKey(rows[next]?.key ?? null);
  };
  const handler = useRef(handleKey);
  handler.current = handleKey;
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const onDocKey = (event: KeyboardEvent) => handler.current(event);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onDocKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onDocKey, true);
    };
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (isImeKey(e.nativeEvent)) return;
    if (!open && ["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
      e.preventDefault();
      show();
    }
  };

  const activeId = open && active >= 0 ? `${id}-row-${active}` : undefined;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        aria-activedescendant={canSearch ? undefined : activeId}
        disabled={disabled}
        data-open={open || undefined}
        data-searchable={canSearch || undefined}
        onClick={() => (open ? close(false) : show())}
        onKeyDown={onKeyDown}
        className={`ui-select flex min-w-0 items-center text-left ${TRIGGER[size]} ${className}`}
      >
        {prefix && <span className="shrink-0 text-[var(--ink-muted)]">{prefix}</span>}
        {selected?.leading && <span className="flex shrink-0 items-center">{selected.leading}</span>}
        <span className={`min-w-0 flex-1 truncate ${selected ? "text-[var(--ink-primary)]" : "text-[var(--ink-muted)]"}`}>
          {selected ? (selected.text ?? selected.label) : placeholder}
        </span>
        <ChevronDown className="ui-select-chevron h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" strokeWidth={2.2} />
      </button>
      {mounted &&
        place &&
        createPortal(
          <div
            ref={menuRef}
            data-state={phase === "entered" ? "open" : "closed"}
            data-side={place.side}
            onPointerDown={(e) => {
              if (e.target !== fieldRef.current) e.preventDefault();
            }}
            className="float-surface float-menu float-motion fixed z-[70] overflow-hidden rounded-[12px]"
            inert={!open}
            style={menuStyle(place, canSearch, contentHeight)}
          >
            {canSearch && (
              <div className="relative shrink-0 px-1 pt-0.5" style={{ height: SEARCH_HEIGHT }}>
                <Search size={14} aria-hidden className="pointer-events-none absolute left-3 top-3 text-zinc-500" />
                <input
                  ref={fieldRef}
                  role="combobox"
                  aria-autocomplete="list"
                  aria-expanded={open}
                  aria-controls={`${id}-list`}
                  aria-activedescendant={activeId}
                  aria-label={`搜索${ariaLabel}`}
                  placeholder={`搜索${ariaLabel}`}
                  autoComplete="off"
                  spellCheck={false}
                  value={filter}
                  onChange={(e) => search(e.target.value)}
                  className="ui-field h-8 w-full text-[12px]"
                  style={{ paddingLeft: 28 }}
                />
              </div>
            )}
            <div
              ref={listRef}
              id={`${id}-list`}
              role="listbox"
              aria-label={ariaLabel}
              className="overflow-y-auto overscroll-contain"
              style={{ maxHeight: listHeight }}
              onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
            >
              {rows.length === 0 && <div className="py-2 text-center text-[12px] text-zinc-500">无匹配选项</div>}
              <div role="presentation" className="relative" style={{ height: rows.length * OPTION_HEIGHT }}>
                {menuIndices(rows.length, scrollTop, listHeight, active).map((i) => {
                  const row = rows[i];
                  if (!row) return null;
                  const opt = options[row.optionIndex];
                  const isSel = row.optionIndex >= 0 && row.optionIndex === selectedIdx;
                  return (
                    <button
                      type="button"
                      tabIndex={-1}
                      disabled={row.disabled}
                      key={row.key}
                      id={`${id}-row-${i}`}
                      role="option"
                      data-row={i}
                      aria-posinset={i + 1}
                      aria-setsize={rows.length}
                      aria-selected={isSel}
                      aria-disabled={row.disabled || undefined}
                      data-active={active === i || undefined}
                      data-clear={!opt || undefined}
                      onPointerMove={() => {
                        if (row.disabled || i === active) return;
                        followKey.current = false;
                        setActiveKey(row.key);
                      }}
                      onClick={() => commit(i)}
                      className="float-item absolute inset-x-0 flex cursor-default text-left items-center gap-2 rounded-[8px] px-2.5 transition-colors duration-[var(--motion-hover)] data-[active]:bg-[var(--sys-fill)] aria-disabled:opacity-40"
                      style={{ height: OPTION_HEIGHT, top: i * OPTION_HEIGHT }}
                    >
                      {opt ? (
                        <>
                          {opt.leading && <span className="flex shrink-0 items-center">{opt.leading}</span>}
                          <span
                            className={`min-w-0 flex-1 truncate text-[13px] text-[var(--ink-primary)] ${isSel ? "font-medium" : ""}`}
                            title={opt.text ?? (typeof opt.label === "string" ? opt.label : undefined)}
                          >
                            {opt.label}
                          </span>
                          {opt.hint && <span className="float-item-hint max-w-[42%] truncate text-[11.5px]">{opt.hint}</span>}
                          <Check className={`h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)] ${isSel ? "opacity-100" : "opacity-0"}`} strokeWidth={2.6} />
                        </>
                      ) : (
                        <span className="float-item-hint min-w-0 flex-1 truncate text-[13px]">清除选择</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
