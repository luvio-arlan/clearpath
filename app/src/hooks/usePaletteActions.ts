import { useMemo, useState } from "react";
import type { PaletteAction } from "../lib/commands";
import { api } from "../lib/tauri";
import type { NavKey } from "../lib/workspace";
import type { AppSettingsPatch } from "../types/telemetry";
import type { ThemeId } from "../lib/theme";

interface PaletteOptions {
  theme: ThemeId;
  onNavigate: (page: NavKey) => void;
  onSaveSettings: (patch: AppSettingsPatch) => Promise<void>;
  onProbe: () => Promise<void> | void;
  onCheckUpdate: () => void;
  onToast: (msg: string) => void;
  pages: ReadonlyArray<{ id: string; title: string; keywords?: string }>;
}

/** 主窗口命令面板：页面跳转与高频操作；打开快捷键由 useAppShortcuts 统一分发。 */
export function usePaletteActions({ theme, onNavigate, onSaveSettings, onProbe, onCheckUpdate, onToast, pages: pageDefs }: PaletteOptions) {
  const [open, setOpen] = useState(false);

  const actions = useMemo<PaletteAction[]>(() => {
    const pages: PaletteAction[] = pageDefs.map((item) => ({
      ...item,
      group: "页面",
      run: () => onNavigate(item.id as NavKey),
    }));
    return [
      ...pages,
      {
        id: "action:theme",
        title: "切换外观主题",
        hint: theme === "obsidian" ? "当前 曜石黑" : "当前 简洁白",
        group: "操作",
        keywords: "theme dark light 曜石黑 简洁白",
        run: () => void onSaveSettings({ theme: theme === "obsidian" ? "titanium" : "obsidian" }),
      },
      {
        id: "action:probe",
        title: "重新检测网络",
        hint: "延迟与连通性",
        group: "操作",
        keywords: "probe refresh test 检测 刷新",
        run: () => void onProbe(),
      },
      {
        id: "action:update",
        title: "检查软件更新",
        group: "操作",
        keywords: "update upgrade version 更新 升级",
        run: onCheckUpdate,
      },
      {
        id: "action:collapse",
        title: "收起至状态栏",
        group: "操作",
        keywords: "tray hide minimize 托盘 最小化",
        run: () => void api.collapseToTray().catch(() => onToast("暂时无法收起窗口")),
      },
    ];
  }, [onCheckUpdate, onNavigate, onProbe, onSaveSettings, onToast, pageDefs, theme]);

  return { open, setOpen, actions };
}
