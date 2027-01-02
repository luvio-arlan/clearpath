import type React from "react";
import { Suspense, lazy, useEffect, useState } from "react";
import { useTelemetry } from "../hooks/useTelemetry";
import { usePopoverMotion } from "../hooks/usePopoverMotion";
import { isWindowsPlatform } from "../lib/platform";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { formatTagVersion } from "../lib/updater";
import type { GitHubReleaseInfo } from "../types/telemetry";
import { TrayHoverCard } from "./TrayHoverCard";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { reportError } from "../lib/report";

const loadHudPanel = () => import("./HudPanel");
const HudPanel = lazy(() => loadHudPanel().then((m) => ({ default: m.HudPanel })));
const LiquidTooltipLayer = lazy(() => import("../components/LiquidTooltipLayer").then((m) => ({ default: m.LiquidTooltipLayer })));
const loadMenu = () => import("./TrayContextMenu");
const TrayContextMenu = lazy(() => loadMenu().then((m) => ({ default: m.TrayContextMenu })));

const panelLoading = (
  <div role="status" className="grid h-full place-items-center text-[13px] text-[var(--ink-secondary)]">
    正在加载面板…
  </div>
);

function useUpdateTag() {
  const [tag, setTag] = useState<string | null>(null);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    let received = false;
    let unlisten: (() => void) | null = null;
    subscribeEvent<GitHubReleaseInfo>("cockpit://update-available", (info) => {
      received = true;
      if (active) setTag(info.hasUpdate ? formatTagVersion(info.latestVersion) : null);
    })
      .then(async (fn) => {
        if (!active) return fn();
        unlisten = fn;
        if (received) return;
        const cached = await api.getCachedRelease();
        if (active && !received && cached?.info.hasUpdate) setTag(formatTagVersion(cached.info.latestVersion));
      })
      .catch(reportError("popover.load-panel"));
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);
  return tag;
}

export const PopoverHud: React.FC = () => {
  const t = useTelemetry({ lightweight: true });
  const { mode, placement, phase, transformOrigin } = usePopoverMotion(isWindowsPlatform(t.platformInfo) ? "bottom" : "top");
  const updateTag = useUpdateTag();
  const hover = mode === "hover";
  useEffect(() => {
    void Promise.all([loadHudPanel(), loadMenu()]).catch(reportError("popover.load-panel"));
  }, []);

  return (
    <div className="h-screen w-screen overflow-hidden rounded-[var(--radius-shell)] bg-transparent">
      <div
        data-state={phase}
        data-mode={mode}
        inert={phase !== "open"}
        data-placement={placement}
        style={{ transformOrigin }}
        className={`tray-shell popover-motion h-full w-full overflow-hidden rounded-[var(--radius-shell)] text-[var(--ink-primary)] ${hover ? "hover-lens-shell" : "popover-shell"}`}
      >
        {phase === "idle" ? null : (
          <ErrorBoundary compact resetKey={mode}>
            {hover ? (
              <TrayHoverCard snapshot={t.snapshot} />
            ) : mode === "menu" ? (
              <Suspense fallback={panelLoading}>
                <TrayContextMenu
                  nodes={t.nodes}
                  activeNode={t.activeNode}
                  notice={t.toast}
                  isDemo={t.isDemo}
                  theme={t.theme}
                  supportsTrayTitle={t.platformInfo.supportsTrayTitle}
                  snapshot={t.snapshot}
                  settings={t.settings}
                  availableUpdateTag={updateTag}
                  onSelectNode={t.selectNode}
                  onRefresh={t.refreshNow}
                  onSaveSettings={t.saveSettings}
                />
              </Suspense>
            ) : (
              <Suspense fallback={panelLoading}>
                <HudPanel
                  activeNode={t.activeNode}
                  notice={t.toast}
                  isDemo={t.isDemo}
                  snapshot={t.snapshot}
                  isProbing={t.isProbing}
                  onProbe={t.runFullProbe}
                  onRefresh={t.refreshNow}
                />
              </Suspense>
            )}
          </ErrorBoundary>
        )}
      </div>
      {!hover && phase === "open" && (
        <Suspense fallback={null}>
          <LiquidTooltipLayer />
        </Suspense>
      )}
    </div>
  );
};
