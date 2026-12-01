import React, { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";
import { api, isTauriRuntime } from "../lib/tauri";

export const WindowControls: React.FC = () => {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const win = getCurrentWindow();
    const syncMaximized = () => {
      win
        .isMaximized()
        .then((val) => {
          if (active) setMaximized(val);
        })
        .catch(() => {});
    };

    syncMaximized();
    let unlisten: (() => void) | null = null;
    win
      .onResized(syncMaximized)
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const handleMinimize = () => {
    if (!isTauriRuntime()) return;
    getCurrentWindow().minimize().catch(() => {});
  };

  const handleToggleMaximize = () => {
    if (!isTauriRuntime()) return;
    getCurrentWindow()
      .toggleMaximize()
      .then(() => getCurrentWindow().isMaximized())
      .then((val) => setMaximized(val))
      .catch(() => {});
  };

  const handleClose = () => {
    if (!isTauriRuntime()) return;
    api.collapseToTray().catch(() => {
      getCurrentWindow().close().catch(() => {});
    });
  };

  return (
    <div data-no-drag className="titlebar-nodrag flex shrink-0 items-center gap-0.5">
      <button
        type="button"
        onClick={handleMinimize}
        title="最小化"
        aria-label="最小化窗口"
        className="win-ctrl-btn flex h-8 w-9 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100"
      >
        <Minus className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={handleToggleMaximize}
        title={maximized ? "还原窗口" : "最大化"}
        aria-label={maximized ? "还原窗口" : "最大化窗口"}
        className="win-ctrl-btn flex h-8 w-9 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100"
      >
        {maximized ? <Copy className="h-3 w-3" /> : <Square className="h-3 w-3" />}
      </button>
      <button
        type="button"
        onClick={handleClose}
        title="收起至系统托盘"
        aria-label="收起至系统托盘"
        className="win-ctrl-close flex h-8 w-9 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-rose-500/85 hover:text-white"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};
