import assert from "node:assert/strict";
import test from "node:test";
import { measureStartup } from "./check-startup.mjs";

function manifest() {
  const m = { home: { file: "index.js", isEntry: true, dynamicImports: ["PopoverHud", "CockpitApp"], css: ["base.css"] } };
  const windows = {
    PopoverHud: ["HudPanel", "TrayContextMenu", "LiquidTooltipLayer"],
    CockpitApp: ["ProxyTab", "LiquidTooltipLayer", "WifiDoctorTab", "IpCareTab"],
    ProxyTab: ["RoutingEditor", "RulesPanel"],
  };
  for (const name of Object.values(windows).flat().concat(Object.keys(windows))) {
    m[name] = { file: `${name}.js`, name, isDynamicEntry: true, imports: ["shared"], dynamicImports: windows[name] };
  }
  m.shared = { file: "shared.js", css: ["base.css"], assets: ["icon.png"] };
  return m;
}

test("window startup counts each asset once and excludes optional views", () => {
  const m = manifest();
  m.shared.imports = ["home"];
  const sizes = measureStartup(m, (file) => (file === "IpCareTab.js" ? 2_000_000 : 1));
  assert.deepEqual(sizes, { tray: 7, main: 6, total: 2_000_012 });
});

test("startup detects missing and empty files even in lazy routes", () => {
  const m = manifest();
  assert.throws(() => measureStartup(m, (file) => (file === "RulesPanel.js" ? 0 : 1)), /RulesPanel.js/);
  assert.throws(() => measureStartup(m, (file) => (file === "icon.png" ? 0 : 1)), /icon.png/);
  m.shared.imports = ["missing"];
  assert.throws(() => measureStartup(m, () => 1), /missing/);
});

test("roots stay lazy and neither window initially imports the other or heavy tools", () => {
  for (const [parent, child] of [
    ["home", "CockpitApp"],
    ["HudPanel", "CockpitApp"],
    ["ProxyTab", "PopoverHud"],
    ["ProxyTab", "TrayContextMenu"],
    ["TrayContextMenu", "ProxyTab"],
    ["ProxyTab", "RulesPanel"],
  ]) {
    const m = manifest();
    m[parent].imports = [child];
    assert.throws(() => measureStartup(m, () => 1), new RegExp(child));
  }
  const m = manifest();
  m.CockpitApp.isDynamicEntry = false;
  assert.throws(() => measureStartup(m, () => 1), /CockpitApp/);
  m.CockpitApp.isDynamicEntry = true;
  m.home.dynamicImports = ["PopoverHud"];
  assert.throws(() => measureStartup(m, () => 1), /CockpitApp/);
});

test("a window must be able to load its own panels without entering the other window", () => {
  const m = manifest();
  m.PopoverHud.dynamicImports = ["HudPanel", "LiquidTooltipLayer"];
  m.CockpitApp.dynamicImports.push("TrayContextMenu");
  assert.throws(() => measureStartup(m, () => 1), /TrayContextMenu/);
});
