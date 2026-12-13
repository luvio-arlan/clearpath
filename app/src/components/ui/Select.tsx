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
  const [active, setActive] = useState(-1);
  const { mounted, phase } = useAnimatedPresence(open, 140);
  const place = useAnchoredPosition(triggerRef.current, mounted, {
    minWidth: menuMinWidth,
    maxHeight: 320,
    contentHeight: (options.length + (onClear ? 1 : 0)) * ITEM_H + PAD * 2,
  });
  const selectedIdx = options.findIndex((o) => o.value === value);
  const selected = selectedIdx >= 0 ? options[selectedIdx] : null;

  const step = (from: number, dir: 1 | -1) => {
    for (let i = 1; i <= options.length; i++) {
      const idx = (from + dir * i + options.length * 2) % options.length;
      if (!options[idx]?.disabled) return idx;
    }
    return from;
  };
  const show = () => {
    if (disabled) return;
    triggerRef.current?.focus();
    setActive(selectedIdx >= 0 ? selectedIdx : step(-1, 1));
    setOpen(true);
  };
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  };
  const commit = (idx: number) => {
    const opt = options[idx];
    if (!opt || opt.disabled) return;
    if (opt.value !== value) onChange(opt.value);
    close();
  };

  const keyState = useRef({ active, options, step, commit, close });
  keyState.current = { active, options, step, commit, close };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!triggerRef.current?.contains(t) && !menuRef.current?.contains(t)) keyState.current.close(false);
    };
    const onDocKey = (e: KeyboardEvent) => {
      const s = keyState.current;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        s.close();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setActive((i) => s.step(i, e.key === "ArrowDown" ? 1 : -1));
      } else if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        setActive(e.key === "Home" ? s.step(-1, 1) : s.step(s.options.length, -1));
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        s.commit(s.active);
      } else if (e.key === "Tab") {
        s.close(false);
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onDocKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onDocKey, true);
    };
  }, [open]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 菜单高度变化后重新把活动项滚入视野
  useEffect(() => {
    if (!open || active < 0) return;
    menuRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, place?.maxHeight]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open && ["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
      e.preventDefault();
      show();
    }
  };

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
        aria-activedescendant={open && active >= 0 ? `${id}-${active}` : undefined}
        disabled={disabled}
        data-open={open || undefined}
        onClick={() => (open ? close(false) : show())}
        onKeyDown={onKeyDown}
        className={`ui-select flex min-w-0 items-center text-left ${TRIGGER[size]} ${className}`}
      >
        {prefix && <span className="shrink-0 text-zinc-500">{prefix}</span>}
        {selected?.leading && <span className="flex shrink-0 items-center">{selected.leading}</span>}
        <span className={`min-w-0 flex-1 truncate ${selected ? "text-zinc-100" : "text-zinc-500"}`}>
          {selected ? (selected.text ?? selected.label) : placeholder}
        </span>
        <ChevronDown className="ui-select-chevron h-3.5 w-3.5 shrink-0 text-zinc-500" strokeWidth={2.2} />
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
            className="float-surface float-menu float-motion fixed z-[70] overflow-y-auto overscroll-contain rounded-xl"
            style={{ top: place.top, left: place.left, width: place.width, maxHeight: place.maxHeight, padding: PAD }}
          >
            {onClear && selected && (
              // biome-ignore lint/a11y/useFocusableInteractive: listbox 采用 aria-activedescendant，键盘由触发按钮统一处理
              // biome-ignore lint/a11y/useKeyWithClickEvents: listbox 采用 aria-activedescendant，键盘由触发按钮统一处理
              <div
                role="option"
                aria-selected={false}
                onClick={() => {
                  onClear();
                  close();
                }}
                className="float-item flex items-center gap-2 rounded-lg px-2.5 hover:bg-[var(--sys-fill)]"
                style={{ height: ITEM_H }}
              >
                <span className="float-item-hint min-w-0 flex-1 truncate text-[13px]">清除选择</span>
              </div>
            )}
            {options.map((o, i) => {
              const isSel = i === selectedIdx;
              return (
                // biome-ignore lint/a11y/useKeyWithClickEvents: listbox 采用 aria-activedescendant，键盘由触发按钮统一处理
                // biome-ignore lint/a11y/useFocusableInteractive: listbox 采用 aria-activedescendant，键盘由触发按钮统一处理
                <div
                  key={o.value}
                  id={`${id}-${i}`}
                  data-idx={i}
                  role="option"
                  aria-selected={isSel}
                  aria-disabled={o.disabled || undefined}
                  data-active={i === active || undefined}
                  onPointerMove={() => !o.disabled && i !== active && setActive(i)}
                  onClick={() => commit(i)}
                  className="float-item flex items-center gap-2 rounded-lg px-2.5"
                  style={{ height: ITEM_H }}
                >
                  {o.leading && <span className="flex shrink-0 items-center">{o.leading}</span>}
                  <span className={`min-w-0 flex-1 truncate text-[13px] ${isSel ? "font-medium" : ""}`}>{o.label}</span>
                  {o.hint && <span className="float-item-hint shrink-0 whitespace-nowrap text-[11.5px]">{o.hint}</span>}
                  <Check className={`h-3.5 w-3.5 shrink-0 ${isSel ? "opacity-100" : "opacity-0"}`} strokeWidth={2.6} />
                </div>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
