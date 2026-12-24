import type React from "react";
import { segmentIndex } from "../../lib/segmented";

interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}

/** 视觉轨道保持 38×22；伪元素把可点区域纵向扩到 32px，不改变布局尺寸。 */
export const Switch: React.FC<SwitchProps> = ({ checked, onChange, label, disabled }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className="ui-switch before:absolute before:inset-x-0 before:-inset-y-[5px] before:content-[''] disabled:cursor-not-allowed disabled:opacity-45"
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
  const pad = size === "sm" ? "h-[var(--control-sm)] px-2.5 text-[11.5px]" : "h-[var(--control-md)] px-3.5 text-[12px]";
  return (
    <div role="radiogroup" aria-label={label} className="ui-seg shrink-0">
      {index >= 0 && (
        <span
          aria-hidden
          className="ui-seg-thumb"
          style={{
            width: `calc((100% - 4px) / ${options.length})`,
            transform: `translateX(${index * 100}%)`,
            transition: "transform var(--motion-switch) var(--ease-out)",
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
            className={`relative z-10 flex cursor-pointer items-center justify-center whitespace-nowrap rounded-full font-medium transition-colors duration-[var(--motion-hover)] disabled:cursor-not-allowed disabled:opacity-45 ${pad} ${
              active ? "text-[var(--ink-primary)]" : "text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]"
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
        <h2 className="text-[12px] font-semibold text-[var(--ink-muted)]">{title}</h2>
        {accessory}
      </div>
    )}
    <div className="ui-group">{children}</div>
    {footer && <div className="px-4 text-[12px] leading-relaxed text-[var(--ink-muted)]">{footer}</div>}
  </section>
);

interface FormRowProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  icon?: React.ReactNode;
  children?: React.ReactNode;
  labelId?: string;
  descriptionId?: string;
}

export const FormRow: React.FC<FormRowProps> = ({ title, subtitle, icon, children, labelId, descriptionId }) => (
  <div className={`ui-row form-row ${icon ? "ui-row-iconed" : ""} flex min-h-[48px] items-center justify-between gap-4 px-4 py-3`}>
    <div className="flex min-w-0 items-center gap-3">
      {icon}
      <div className="flex min-w-0 flex-col gap-1">
        <div id={labelId} className="truncate text-[13px] font-medium text-[var(--ink-primary)]" data-tip-overflow="">
          {title}
        </div>
        {subtitle && (
          <div id={descriptionId} className="whitespace-normal break-words text-[12px] leading-[17px] text-[var(--ink-muted)]">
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
