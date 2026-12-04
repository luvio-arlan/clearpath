import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import { readCachedTheme } from "./lib/theme";

document.documentElement.setAttribute("data-theme", readCachedTheme());

const params = new URLSearchParams(window.location.search);
const isPopover = params.get("view") === "popover";

// Per-window entry chunks: the tray popover never downloads/parses the full cockpit (and vice versa).
const Root = isPopover
  ? lazy(() => import("./views/PopoverHud").then((m) => ({ default: m.PopoverHud })))
  : lazy(() => import("./views/CockpitApp").then((m) => ({ default: m.CockpitApp })));

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Suspense fallback={null}>
      <Root />
    </Suspense>
  </React.StrictMode>
);
