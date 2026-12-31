import React, { Suspense, lazy, useEffect } from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import { applyAppearance, readCachedGlassTransparency, readCachedTheme } from "./lib/theme";
import { RootCrashFallback } from "./components/ErrorBoundary";
import { installUiSounds } from "./lib/sound";
import { reportError } from "./lib/report";
import { api, isTauriRuntime } from "./lib/tauri";

const inTauri = isTauriRuntime();
const isMacTauri = inTauri && typeof navigator !== "undefined" && /Mac/i.test(navigator.platform || navigator.userAgent);
document.documentElement.setAttribute("data-runtime", inTauri ? "tauri" : "browser");
applyAppearance(readCachedTheme(), readCachedGlassTransparency());
installUiSounds(isMacTauri ? api.playUiSound : undefined);

const params = new URLSearchParams(window.location.search);
const isPopover = params.get("view") === "popover";

const Root = isPopover
  ? lazy(() => import("./views/PopoverHud").then((m) => ({ default: m.PopoverHud })))
  : lazy(() => import("./views/CockpitApp").then((m) => ({ default: m.CockpitApp })));

/** 与 Root 同在一个 Suspense 里：Root 的懒加载分块就绪、首帧画出后才回报启动耗时（冒烟模式据此测冷启动）。 */
const FirstPaint: React.FC<{ view: "main" | "popover" }> = ({ view }) => {
  useEffect(() => {
    if (!inTauri) return;
    requestAnimationFrame(() => requestAnimationFrame(() => void api.reportFirstPaint(view).catch(reportError("startup.first-paint"))));
  }, [view]);
  return null;
};

const root = document.getElementById("root");
if (!root) throw new Error("Missing application root");

/** 根级边界：懒加载分块失败或壳层异常时展示重载入口，而不是空白窗口。 */
class RootBoundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error) {
    reportError("ui.root-crash")(error.message);
  }

  override render() {
    if (this.state.error) return <RootCrashFallback error={this.state.error} />;
    return this.props.children;
  }
}

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <RootBoundary>
      <Suspense fallback={null}>
        <Root />
        <FirstPaint view={isPopover ? "popover" : "main"} />
      </Suspense>
    </RootBoundary>
  </React.StrictMode>,
);
