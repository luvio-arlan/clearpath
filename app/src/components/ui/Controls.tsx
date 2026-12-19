import type React from "react";
import { segmentIndex } from "../../lib/segmented";

interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}

export const Switch: React.FC<SwitchProps> = ({ checked, onChange, label, disabled }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className="ui-switch disabled:cursor-not-allowed disabled:opacity-45"
  >
    <span />
  </button>
);

interface SegmentOption<T extends string> {
  id: T;
  label: React.ReactNode;
  title?: string;
  disabled?: boolean;
}

interface SegmentedControlProps<T extends string> {
  value: T | null;
  options: ReadonlyArray<SegmentOption<T>>;
  onChange: (next: T) => void;
  label: string;
  size?: "sm" | "md";
  disabled?: boolean;
}

export function SegmentedControl<T extends string>({ value, options, onChange, label, size = "md", disabled }: SegmentedControlProps<T>) {
  const index = options.findIndex((opt) => opt.id === value);
  const tabStop = index >= 0 && !options[index]?.disabled ? index : options.findIndex((opt) => !opt.disabled);
  const pad = size === "sm" ? "px-2.5 py-[3px] text-[11.5px]" : "px-3.5 py-[5px] text-[12px]";
  return (
    <div role="radiogroup" aria-label={label} className="ui-seg shrink-0">
      {index >= 0 && (
        <span
          aria-hidden
          className="ui-seg-thumb"
          style={{
            width: `calc((100% - 4px) / ${options.length})`,
            transform: `translateX(${index * 100}%)`,
          }}
        />
      )}
      {options.map((opt, position) => {
        const active = opt.id === value;
        return (
          // biome-ignore lint/a11y/useSemanticElements: 自绘分段控件：button 加 ARIA 角色，配合方向键漫游焦点
          <button
            key={opt.id}
            type="button"
            role="radio"
            disabled={disabled || opt.disabled}
            aria-checked={active}
            tabIndex={position === tabStop ? 0 : -1}
            onKeyDown={(event) => {
              if (event.altKey || event.metaKey || event.ctrlKey) return;
              const next = segmentIndex(
                event.key,
                position,
                options.length,
                options.map((opt) => !!opt.disabled),
              );
              if (next == null) return;
              event.preventDefault();
              event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
              const target = options[next];
              if (target && next !== index) onChange(target.id);
            }}
            title={opt.title}
            onClick={() => onChange(opt.id)}
            className={`relative z-10 cursor-pointer whitespace-nowrap rounded-full font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${pad} ${
              active ? "text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

interface FormSectionProps {
  title?: React.ReactNode;
  footer?: React.ReactNode;
  accessory?: React.ReactNode;
  children: React.ReactNode;
}

export const FormSection: React.FC<FormSectionProps> = ({ title, footer, accessory, children }) => (
  <section className="form-section flex flex-col gap-2.5">
    {(title || accessory) && (
      <div className="flex items-center justify-between gap-3 px-4">
        <h2 className="text-[12px] font-semibold text-zinc-400">{title}</h2>
        {accessory}
      </div>
    )}
    <div className="ui-group">{children}</div>
    {footer && <div className="px-4 text-[12px] leading-relaxed text-zinc-500">{footer}</div>}
  </section>
);

interface FormRowProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  icon?: React.ReactNode;
  children?: React.ReactNode;
}

export const FormRow: React.FC<FormRowProps> = ({ title, subtitle, icon, children }) => (
  <div className={`ui-row form-row ${icon ? "ui-row-iconed" : ""} flex min-h-[48px] items-center justify-between gap-4 px-4 py-3`}>
    <div className="flex min-w-0 items-center gap-3">
      {icon}
      <div className="flex min-w-0 flex-col gap-[4px]">
        <div className="truncate text-[13px] font-medium text-zinc-100" data-tip-overflow="">
          {title}
        </div>
        {subtitle && (
          <div className="truncate text-[12px] text-zinc-500" data-tip-overflow="">
            {subtitle}
          </div>
        )}
      </div>
    </div>
    {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
  </div>
);

export const IconTile: React.FC<{ tone: string; children: React.ReactNode }> = ({ tone, children }) => (
  <span className={`flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[7px] text-white shadow-sm ${tone}`}>{children}</span>
);
