import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import { applyAppearance, readCachedGlassTransparency, readCachedTheme } from "./lib/theme";

document.documentElement.setAttribute(
  "data-runtime",
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window ? "tauri" : "browser",
);
applyAppearance(readCachedTheme(), readCachedGlassTransparency());

const params = new URLSearchParams(window.location.search);
const isPopover = params.get("view") === "popover";

const Root = isPopover
  ? lazy(() => import("./views/PopoverHud").then((m) => ({ default: m.PopoverHud })))
  : lazy(() => import("./views/CockpitApp").then((m) => ({ default: m.CockpitApp })));

const root = document.getElementById("root");
if (!root) throw new Error("Missing application root");

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <Suspense fallback={null}>
      <Root />
    </Suspense>
  </React.StrictMode>
);
