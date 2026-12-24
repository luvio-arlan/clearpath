import type React from "react";
import { Keyboard } from "lucide-react";
import { FormRow, FormSection, IconTile, Switch } from "../ui/Controls";

/** 与后端 shortcuts.rs BINDINGS 一致；全局生效，应用在后台时也能用。 */
const BINDINGS = [
  { keys: ["Alt", "P"], label: "开启 / 关闭代理" },
  { keys: ["Alt", "G"], label: "规则 / 全局模式切换" },
  { keys: ["Alt", "C"], label: "显示主窗口" },
] as const;

const Kbd: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <kbd className="inline-flex h-6 min-w-[24px] items-center justify-center rounded-md bg-fill px-1.5 font-mono-num text-[11.5px] text-[var(--ink-secondary)]">
    {children}
  </kbd>
);

export const ShortcutSection: React.FC<{ enabled: boolean; mac: boolean; onChange: (on: boolean) => void }> = ({ enabled, mac, onChange }) => {
  const mod = mac ? "⌘" : "Ctrl";
  const alt = mac ? "⌥" : "Alt";
  return (
    <FormSection
      title="全局快捷键"
      footer={
        enabled
          ? "已请求系统注册以下组合；被其他 App 占用的组合会自动跳过，当前界面不逐项显示注册结果。"
          : "启用后向系统注册以下组合；被其他 App 占用的组合会自动跳过。"
      }
    >
      <FormRow
        title="启用全局快捷键"
        subtitle="应用在后台时也能一键操作"
        icon={
          <IconTile tone="bg-violet-500">
            <Keyboard className="h-[15px] w-[15px]" />
          </IconTile>
        }
      >
        <Switch label="启用全局快捷键" checked={enabled} onChange={onChange} />
      </FormRow>
      {BINDINGS.map((b) => (
        <FormRow key={b.label} title={b.label}>
          <span className={`flex items-center gap-1 ${enabled ? "" : "opacity-45"}`} role="img" aria-label={`${mod} ${alt} ${b.keys[1]}`}>
            <Kbd>{mod}</Kbd>
            <Kbd>{alt}</Kbd>
            <Kbd>{b.keys[1]}</Kbd>
          </span>
        </FormRow>
      ))}
    </FormSection>
  );
};
