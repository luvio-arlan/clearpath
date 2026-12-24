import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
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
const ITEM_H = 32;
const PAD = 5;
const CLEAR_KEY = "\u0000clear";

interface SelectProps<T extends string> {
  value: T;
  options: ReadonlyArray<SelectOption<T>>;
  onChange: (value: T) => void;
  placeholder?: string;
  size?: Size;
  className?: string;
  menuMinWidth?: number;
  prefix?: React.ReactNode;
  disabled?: boolean;
  /** 传入后，已选中时菜单顶部多一项「清除选择」。 */
  onClear?: () => void;
  "aria-label": string;
}

interface Row {
  key: string;
  kind: "clear" | "option";
  /** 在 options 中的下标；清除行为 -1。 */
  optionIndex: number;
  disabled: boolean;
}

function stableKeys(options: ReadonlyArray<{ value: string }>): Map<string, string> {
  const counts = new Map<string, number>();
  for (const o of options) counts.set(o.value, (counts.get(o.value) ?? 0) + 1);
  const seen = new Map<string, number>();
  const keys = new Map<string, string>();
  options.forEach((o, i) => {
    const total = counts.get(o.value) ?? 1;
    const n = (seen.get(o.value) ?? 0) + 1;
    seen.set(o.value, n);
    keys.set(`i:${i}`, total > 1 ? `opt:${o.value}#${n}` : `opt:${o.value}`);
  });
  return keys;
}

function nextEnabledRow(rows: Row[], from: number, dir: 1 | -1, current: string | null): string | null {
  if (rows.length === 0) return null;
  const curIdx = current == null ? -1 : rows.findIndex((r) => r.key === current);
  const start = curIdx >= 0 ? curIdx : from;
  for (let step = 1; step <= rows.length; step++) {
    const idx = (((start + dir * step) % rows.length) + rows.length) % rows.length;
    const row = rows[idx];
    if (row && !row.disabled) return row.key;
  }
  return current;
}

interface SelectState {
  activeKey: string | null;
  rows: Row[];
  commit: (key: string | null) => void;
  close: (refocus?: boolean) => void;
  setActiveKey: (key: string | null) => void;
}

function handleSelectKey(e: KeyboardEvent, s: SelectState): void {
  if (e.isComposing) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    s.close();
    return;
  }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const next = nextEnabledRow(s.rows, -1, e.key === "ArrowDown" ? 1 : -1, s.activeKey);
    if (next != null) s.setActiveKey(next);
    return;
  }
  if (e.key === "Home" || e.key === "End") {
    e.preventDefault();
    const next = e.key === "Home" ? nextEnabledRow(s.rows, -1, 1, null) : nextEnabledRow(s.rows, s.rows.length, -1, null);
    if (next != null) s.setActiveKey(next);
    return;
  }
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    s.commit(s.activeKey);
    return;
  }
  if (e.key === "Tab") s.close(false);
}

export function Select<T extends string>({
  value,
  options,
  onChange,
  placeholder = "请选择",
  size = "md",
  className = "",
  menuMinWidth = 180,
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

  // 清除动作与普通选项进入同一逻辑行数组：方向键、Home/End 与 Enter 都按这张表计算。
  const optionKeys = stableKeys(options);
  const rows: Row[] = hasClear ? [{ key: CLEAR_KEY, kind: "clear", optionIndex: -1, disabled: false }] : [];
  const optionRows: Row[] = options.map((o, i) => ({
    key: optionKeys.get(`i:${i}`) ?? `opt:${o.value}`,
    kind: "option",
    optionIndex: i,
    disabled: !!o.disabled,
  }));
  rows.push(...optionRows);
  const rowHeight = rows.length * ITEM_H + PAD * 2;

  const place = useAnchoredPosition(triggerRef.current, mounted, {
    minWidth: menuMinWidth,
    maxHeight: 320,
    contentHeight: Math.max(ITEM_H + PAD * 2, rowHeight),
  });

  const initialKey = (): string | null => {
    const selectedRow = rows.find((r) => r.kind === "option" && r.optionIndex === selectedIdx && !r.disabled);
    if (selectedRow) return selectedRow.key;
    return rows.find((r) => !r.disabled)?.key ?? null;
  };

  const show = () => {
    if (disabled) return;
    triggerRef.current?.focus();
    setActiveKey(initialKey());
    setOpen(true);
  };
  const close = (refocus = true) => {
    setOpen(false);
    setActiveKey(null);
    if (refocus) triggerRef.current?.focus();
  };
  const commit = (key: string | null) => {
    if (key == null) return;
    const row = rows.find((r) => r.key === key);
    if (!row || row.disabled) return;
    if (row.kind === "clear") {
      onClear?.();
      close();
      return;
    }
    const opt = row.optionIndex >= 0 ? options[row.optionIndex] : undefined;
    if (!opt || opt.disabled) return;
    if (opt.value !== value) onChange(opt.value);
    close();
  };

  const stateRef = useRef<SelectState>({ activeKey, rows, commit, close, setActiveKey });
  stateRef.current = { activeKey, rows, commit, close, setActiveKey };

  // 选项异步重排或已选项被禁用后，活动行必须落在第一个可用行。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在打开时与行集合变化时校验活动项
  useEffect(() => {
    if (!open) return;
    const s = stateRef.current;
    const current = s.activeKey;
    const row = current == null ? undefined : s.rows.find((r) => r.key === current);
    if (!row || row.disabled) {
      setActiveKey(initialKey() ?? nextEnabledRow(rows, -1, 1, null));
    }
  }, [open, value, options.length, hasClear]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!triggerRef.current?.contains(t) && !menuRef.current?.contains(t)) stateRef.current.close(false);
    };
    const onDocKey = (e: KeyboardEvent) => handleSelectKey(e, stateRef.current);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onDocKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onDocKey, true);
    };
  }, [open]);

  const activeRowIdx = rows.findIndex((r) => r.key === activeKey);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 菜单高度变化后重新把活动项滚入视野
  useEffect(() => {
    if (!open || activeRowIdx < 0) return;
    menuRef.current?.querySelector<HTMLElement>(`[data-row="${activeRowIdx}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, activeRowIdx, place?.maxHeight]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (!open && ["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
      e.preventDefault();
      show();
    }
  };

  const activeId = open && activeRowIdx >= 0 ? `${id}-row-${activeRowIdx}` : undefined;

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
        aria-activedescendant={activeId}
        disabled={disabled}
        data-open={open || undefined}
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
            id={`${id}-list`}
            role="listbox"
            aria-label={ariaLabel}
            data-state={phase === "entered" ? "open" : "closed"}
            data-side={place.side}
            onPointerDown={(e) => e.preventDefault()}
            className="float-surface float-menu float-motion fixed z-[70] overflow-y-auto overscroll-contain rounded-[12px]"
            style={{ top: place.top, left: place.left, width: place.width, maxHeight: place.maxHeight, padding: PAD }}
          >
            {rows.map((row, i) => {
              const active = row.key === activeKey;
              const common = {
                id: `${id}-row-${i}`,
                "data-row": i,
                role: "option" as const,
                "aria-selected": row.kind === "option" && row.optionIndex === selectedIdx,
                "aria-disabled": row.disabled || undefined,
                "aria-label": row.kind === "clear" ? "清除选择" : undefined,
                "data-active": active || undefined,
                "data-clear": row.kind === "clear" || undefined,
                onPointerMove: () => !row.disabled && row.key !== activeKey && setActiveKey(row.key),
                onClick: () => commit(row.key),
                className:
                  "float-item flex cursor-default items-center gap-2 rounded-[8px] px-2.5 transition-colors duration-[var(--motion-hover)] data-[active]:bg-[var(--sys-fill)] aria-disabled:opacity-40",
                style: { height: ITEM_H },
              };
              if (row.kind === "clear") {
                return (
                  <div key={row.key} {...common}>
                    <span className="float-item-hint min-w-0 flex-1 truncate text-[13px]">清除选择</span>
                  </div>
                );
              }
              const o = row.optionIndex >= 0 ? options[row.optionIndex] : undefined;
              if (!o) return null;
              const isSel = row.optionIndex === selectedIdx;
              return (
                <div key={row.key} {...common}>
                  {o.leading && <span className="flex shrink-0 items-center">{o.leading}</span>}
                  <span className={`min-w-0 flex-1 truncate text-[13px] text-[var(--ink-primary)] ${isSel ? "font-medium" : ""}`}>{o.label}</span>
                  {o.hint && <span className="float-item-hint shrink-0 whitespace-nowrap text-[11.5px]">{o.hint}</span>}
                  <Check className={`h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)] ${isSel ? "opacity-100" : "opacity-0"}`} strokeWidth={2.6} />
                </div>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
