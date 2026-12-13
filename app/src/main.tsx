import React, { Suspense, lazy, useEffect } from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import { applyAppearance, readCachedGlassTransparency, readCachedTheme } from "./lib/theme";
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

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <Suspense fallback={null}>
      <Root />
      <FirstPaint view={isPopover ? "popover" : "main"} />
    </Suspense>
  </React.StrictMode>,
);
