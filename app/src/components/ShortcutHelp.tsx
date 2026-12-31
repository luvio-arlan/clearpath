import type React from "react";
import { X } from "lucide-react";
import { IconButton } from "./ui/Primitives";
import { APP_SHORTCUTS } from "../lib/shortcuts";
import { AnimatedModal } from "./AnimatedModal";

const Kbd: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <kbd className="inline-flex h-6 min-w-[24px] items-center justify-center rounded-md bg-fill px-1.5 font-mono-num text-[11.5px] text-[var(--ink-secondary)]">
    {children}
  </kbd>
);

/** 应用内快捷键速查（? 打开）；与设置页「全局快捷键」并列，后者由系统注册、后台也生效。 */
export const ShortcutHelp: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => (
  <AnimatedModal open={open} onClose={onClose} aria-label="快捷键" panelClassName="max-w-[420px]">
    <div className="mb-2 flex items-center justify-between">
      <h2 className="text-[16px] font-semibold text-[var(--ink-primary)]">快捷键</h2>
      <IconButton label="关闭快捷键" onClick={onClose} icon={<X size={15} aria-hidden />} />
    </div>
    <dl className="divide-y divide-hairline">
      {APP_SHORTCUTS.map((item) => (
        <div key={item.label} className="flex items-center justify-between gap-3 py-2.5 text-[12.5px]">
          <dt className="min-w-0 text-[var(--ink-secondary)]">{item.label}</dt>
          <dd className="flex shrink-0 items-center gap-1">
            {item.keys.map((key) => (
              <Kbd key={key}>{key}</Kbd>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  </AnimatedModal>
);
