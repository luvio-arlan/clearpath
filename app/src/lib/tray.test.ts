import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildBrowserPreviewData } from "./preview.ts";
import { localTray } from "./tray.ts";

test("local tray never substitutes a host score, delay or speed when the engine stops", () => {
  const { snapshot } = buildBrowserPreviewData();
  snapshot.rttMs = 900;
  snapshot.localShield.mihomoConnected = true;
  snapshot.localShield.localDownBps = 202;
  snapshot.localShield.tunEnabled = false;
  snapshot.localShield.ipv6Leak = false;
  const active = localTray(snapshot);
  assert.equal(active.delay, 68);
  assert.equal(active.down, 202);
  assert.equal(active.badge.label, "运行中");
  assert.match(active.title, /东京/);
  assert.ok(snapshot.subscription);
  snapshot.subscription.mihomoConnected = false;
  assert.equal(localTray(snapshot).delay, null);
  snapshot.subscription.mihomoConnected = true;
  snapshot.localShield.mihomoConnected = false;
  const off = localTray(snapshot);
  assert.equal(off.delay, null);
  assert.equal(off.down, null);
  assert.equal(off.connections, null);
  assert.equal(off.ipv6, "—");
  assert.equal(off.title, "自有订阅");
  assert.equal(off.badge.label, "未开启");
});

test("direct mode and unmeasured IPv6 remain distinguishable from leakage", () => {
  const { snapshot } = buildBrowserPreviewData();
  snapshot.localShield.mihomoConnected = true;
  snapshot.localShield.ipv6Leak = null;
  assert.equal(localTray(snapshot).ipv6, "—");
  snapshot.localShield.ipv6Leak = true;
  assert.equal(localTray(snapshot).badge.status, "critical");
  snapshot.localShield.mode = "direct";
  assert.equal(localTray(snapshot).delay, null);
  assert.equal(localTray(snapshot).badge.label, "直连");
  assert.equal(localTray(null).badge.label, "读取中");
});

test("native popover bounds include borders, explicit row heights and gaps", () => {
  const rust = readFileSync(new URL("../../src-tauri/src/tray/layout.rs", import.meta.url), "utf8");
  const settings = JSON.parse(readFileSync(new URL("../../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  const window = settings.app.windows.find((w: { label: string }) => w.label === "popover");
  const inset = 2 * (1 + 16);
  const size = (name: string, value: number) => assert.ok(rust.includes(`${name}: f64 = ${value}.0;`), name);
  size("HUD_LOGICAL_WIDTH", window.width);
  size("HUD_LOGICAL_HEIGHT", window.height);
  size("MENU_LOGICAL_WIDTH", 384);
  size("HOVER_LOGICAL_WIDTH", 384);
  size("HOVER_LOGICAL_HEIGHT", inset + 36 + 12 + 54);
  size("MENU_LOGICAL_HEIGHT", inset + 48 + 44 + 44 + 100 + 34 + 4 * 12);
  assert.equal(window.height - inset - 44 - 60 - 48 - 44 - 40 - 5 * 12, 162);
  assert.equal(window.width - inset, 374);
});
