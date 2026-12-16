import test from "node:test";
import assert from "node:assert/strict";
import {
  checkFrontendAsyncGuards,
  checkFrontendGraph,
  checkNavTabsParity,
  checkNoTodoMarkers,
  checkPlatformCfgRatchet,
  checkPopoverHardening,
  checkRuntimeBaseline,
  checkRustSafetyAndHygiene,
  checkToolchainPinned,
} from "./lint-garden.mjs";

test("T2 negative-control: popover hardening rejects missing acceptFirstMouse, unconditional global dismiss, and macOS set_focusable", () => {
  const bad = checkPopoverHardening({
    tauriConf: { app: { windows: [{ label: "popover", focus: false }] } },
    rsSources: [
      {
        rel: "app/src-tauri/src/platform/window.rs",
        text: "fn arm() { NSEvent::addGlobalMonitorForEventsMatchingMask_handler(mask, &blk); }",
      },
      {
        rel: "app/src-tauri/src/tray/mod.rs",
        text: "fn open(pop: &W) {\n  let _ = pop.set_focusable(true);\n}",
      },
    ],
  });
  assert.ok(bad.some((m) => m.includes("[POPOVER_ACCEPT_FIRST_MOUSE]")));
  assert.ok(bad.some((m) => m.includes("[MACOS_POPOVER_DISMISS_EXEMPT]")));
  assert.ok(bad.some((m) => m.includes("[NO_TAO_SET_FOCUSABLE_ON_PANEL]")));

  const good = checkPopoverHardening({
    tauriConf: { app: { windows: [{ label: "popover", acceptFirstMouse: true }] } },
    rsSources: [
      {
        rel: "app/src-tauri/src/platform/popover_dismiss.rs",
        text: "fn arm() { should_dismiss_for_mouse_down(); NSEvent::addGlobalMonitorForEventsMatchingMask_handler(mask, &blk); }",
      },
      {
        rel: "app/src-tauri/src/tray/mod.rs",
        text: '#[cfg(not(target_os = "macos"))]\n{\n  let _ = pop.set_focusable(interactive);\n}',
      },
    ],
  });
  assert.deepEqual(good, []);
});

test("T2 negative-control: Rust safety gate rejects crate-wide allow(dead_code), accept spin, raw UTF-8 tail slice, and sync tokio::spawn", () => {
  const bad = checkRustSafetyAndHygiene([
    { rel: "app/helper/src/protocol.rs", text: "#![allow(dead_code)]\npub const X: u8 = 1;" },
    { rel: "app/helper/src/server.rs", text: "async fn serve() { loop { let Ok(c) = listener.accept().await else { continue }; } }" },
    { rel: "app/src-tauri/src/subscription/headers.rs", text: "fn f(s: &str) -> &str { &s[s.len() - 4..] }" },
    { rel: "app/src-tauri/src/mihomo/logs.rs", text: "pub fn poll() {\n  tokio::spawn(run());\n}" },
  ]);
  assert.ok(bad.some((m) => m.includes("[NO_CRATE_WIDE_ALLOW_DEAD_CODE]")));
  assert.ok(bad.some((m) => m.includes("[NO_SILENT_ACCEPT_SPIN]")));
  assert.ok(bad.some((m) => m.includes("[NO_UNSAFE_UTF8_TAIL_SLICE]")));
  assert.ok(bad.some((m) => m.includes("[NO_SYNC_TOKIO_SPAWN]")));

  const good = checkRustSafetyAndHygiene([
    { rel: "app/helper/src/protocol.rs", text: "#[allow(dead_code)]\npub const X: u8 = 1;" },
    {
      rel: "app/src-tauri/src/subscription/headers.rs",
      text: "fn f(s: &str) -> &str {\n  if s.is_char_boundary(s.len() - 4) { return &s[s.len() - 4..]; }\n  s\n}\n#[cfg(test)]\nmod tests { fn t(s: &str) { let _ = &s[s.len() - 1..]; } }",
    },
    { rel: "app/src-tauri/src/mihomo/logs.rs", text: "pub fn poll() {\n  tauri::async_runtime::spawn(run());\n}" },
  ]);
  assert.deepEqual(good, []);
});

test("T2 negative-control: NAV_TABS parity and frontend async guards catch drift and uncaught promises", () => {
  const navBad = checkNavTabsParity({
    workspaceTs: 'const PROXY_PAGES = {\n  proxy: "overview",\n  rules: "rules",\n} as const;\nexport const HOST_PAGES = ["overview"] as const;',
    windowCommandsRs: 'const NAV_TABS: [&str; 4] = ["overview", "proxy", "wifi", "settings"];',
  });
  assert.ok(navBad.some((m) => m.includes("'rules'")));
  assert.ok(navBad.some((m) => m.includes("'shield'")));

  const feBad = checkFrontendAsyncGuards([{ rel: "app/src/hooks/x.ts", text: "void unlisten.then((fn) => fn());\nvoid openUrl(url);" }]);
  assert.ok(feBad.some((m) => m.includes("[NO_UNCAUGHT_UNLISTEN]")));
  assert.ok(feBad.some((m) => m.includes("[NO_UNCAUGHT_OPENURL]")));

  const feGood = checkFrontendAsyncGuards([
    { rel: "app/src/hooks/x.ts", text: 'void unlisten.then((fn) => fn()).catch(reportError("unlisten"));\nvoid openUrl(url).catch(reportError("open-url"));' },
  ]);
  assert.deepEqual(feGood, []);
});

test("T2 negative-control: swallowed promise rejections and empty catch blocks are rejected", () => {
  const bad = checkFrontendAsyncGuards([
    { rel: "app/src/a.ts", text: "void api.ping().catch(() => {});" },
    { rel: "app/src/b.ts", text: "const r = await api.ping().catch(() => null);" },
    { rel: "app/src/c.ts", text: "try {\n  run();\n} catch {\n}\n" },
    { rel: "app/src/d.ts", text: "try {\n  run();\n} catch (e) {\n  /* 忽略 */\n}\n" },
    { rel: "app/src/e.ts", text: "try {\n  save();\n} catch {\n  return;\n}\n" },
  ]);
  for (const rel of ["a", "b", "c", "d", "e"]) {
    assert.ok(
      bad.some((m) => m.includes("[NO_SWALLOWED_ERROR]") && m.includes(`app/src/${rel}.ts`)),
      rel,
    );
  }
  const good = checkFrontendAsyncGuards([
    { rel: "app/src/a.ts", text: 'void api.ping().catch(reportError("ping"));' },
    { rel: "app/src/b.ts", text: 'const r = await api.ping().catch(recover("ping", null));' },
    { rel: "app/src/c.ts", text: "try {\n  run();\n} catch {\n  setFailed(true);\n}\n" },
    { rel: "app/src/d.ts", text: "try {\n  return JSON.parse(s);\n} catch {\n  return fallback;\n}\n" },
  ]);
  assert.deepEqual(
    good.filter((m) => m.includes("[NO_SWALLOWED_ERROR]")),
    [],
  );
});

test("T2 negative-control: frontend layer direction and import cycles are rejected", () => {
  const bad = checkFrontendGraph([
    { rel: "app/src/lib/a.ts", text: 'import { useX } from "../hooks/useX";' },
    { rel: "app/src/hooks/useX.ts", text: 'import { Card } from "../components/Card";\nexport const useX = 1;' },
    { rel: "app/src/components/Card.tsx", text: 'import { Page } from "../views/Page";\nexport const Card = 1;' },
    { rel: "app/src/views/Page.tsx", text: "export const Page = 1;" },
    { rel: "app/src/types/a.ts", text: 'import type { B } from "./b";\nexport type A = B;' },
    { rel: "app/src/types/b.ts", text: 'import type { A } from "./a";\nexport type B = A;' },
  ]);
  for (const edge of ["lib/a.ts -> hooks", "hooks/useX.ts -> components", "components/Card.tsx -> views"]) {
    assert.ok(
      bad.some((m) => m.includes("[LAYER_DIRECTION]") && m.includes(edge)),
      edge,
    );
  }
  assert.ok(bad.some((m) => m.includes("[NO_IMPORT_CYCLE]") && m.includes("types/a.ts") && m.includes("types/b.ts")));

  const good = checkFrontendGraph([
    { rel: "app/src/views/Page.tsx", text: 'import { Card } from "../components/Card";\nconst Lazy = import("../components/Heavy");' },
    { rel: "app/src/components/Card.tsx", text: 'import { useX } from "../hooks/useX";\nimport type { T } from "../types/t";' },
    { rel: "app/src/hooks/useX.ts", text: 'import { f } from "../lib/f.ts";' },
    { rel: "app/src/lib/f.ts", text: 'import type { T } from "../types/t";\nexport const f = 1;' },
    { rel: "app/src/types/t.ts", text: "export type T = 1;" },
  ]);
  assert.deepEqual(good, []);
});

test("T2 negative-control: platform cfg outside platform/ is frozen by the ratchet", () => {
  const sources = [
    { rel: "app/src-tauri/src/engine/a.rs", text: '#[cfg(target_os = "macos")]\nfn a() {}\n#[cfg(windows)]\nfn b() {}' },
    { rel: "app/src-tauri/src/wifi/b.rs", text: "#[cfg(unix)]\nfn c() {}" },
    { rel: "app/src-tauri/src/platform/c.rs", text: "#[cfg(windows)]\nfn d() {}\n#[cfg(unix)]\nfn e() {}" },
    { rel: "app/src-tauri/src/mihomo/d.rs", text: "fn f() {}\n#[cfg(test)]\nmod tests {\n  #[cfg(windows)]\n  fn g() {}\n}" },
  ];
  const bad = checkPlatformCfgRatchet(sources, { "app/src-tauri/src/engine/a.rs": 1, "app/src-tauri/src/gone.rs": 2 });
  assert.ok(bad.some((m) => m.includes("engine/a.rs: 2 platform #[cfg] attributes, frozen at 1")));
  assert.ok(bad.some((m) => m.includes("wifi/b.rs: 1 platform #[cfg] attributes, frozen at 0")));
  assert.ok(bad.some((m) => m.includes("gone.rs: listed")));
  assert.equal(bad.length, 3);

  const loosened = checkPlatformCfgRatchet(sources, { "app/src-tauri/src/engine/a.rs": 3, "app/src-tauri/src/wifi/b.rs": 1 });
  assert.ok(loosened.some((m) => m.includes("engine/a.rs: down to 2 from 3")));

  const good = checkPlatformCfgRatchet(sources, { "app/src-tauri/src/engine/a.rs": 2, "app/src-tauri/src/wifi/b.rs": 1 });
  assert.deepEqual(good, []);
});

test("T2 negative-control: CI may not carry its own toolchain versions", () => {
  const bad = checkToolchainPinned([
    {
      rel: ".github/workflows/x.yml",
      text: "      - uses: pnpm/action-setup@abc # v4\n        with:\n          version: 10\n      - uses: actions/setup-node@abc\n        with:\n          node-version: 22\n      - uses: dtolnay/rust-toolchain@abc # stable\n",
    },
  ]);
  for (const what of ["floating action", "hard-coded Node", "hard-coded pnpm"]) {
    assert.ok(
      bad.some((m) => m.includes("[TOOLCHAIN_PINNED]") && m.includes(what)),
      what,
    );
  }
  const good = checkToolchainPinned([
    {
      rel: ".github/workflows/x.yml",
      text: "      - uses: pnpm/action-setup@abc # v4\n      - uses: actions/setup-node@abc\n        with:\n          node-version-file: .node-version\n      - run: rustup toolchain install --no-self-update\n",
    },
  ]);
  assert.deepEqual(good, []);
});

test("T2 negative-control: TODO and FIXME markers are rejected in source", () => {
  const bad = checkNoTodoMarkers([
    { rel: "app/src/lib/a.ts", text: "const a = 1;\n// TODO: handle errors" },
    { rel: "app/src-tauri/src/b.rs", text: "fn b() {} // FIXME later" },
  ]);
  assert.equal(bad.length, 2);
  assert.ok(bad[0].includes("a.ts:2"));
  assert.deepEqual(checkNoTodoMarkers([{ rel: "app/src/lib/c.ts", text: "const todoList = [];\nconst stodo = 1;" }]), []);
});

test("T2 negative-control: TS lib may not declare built-ins the oldest WebView lacks", () => {
  const vite = 'build: { target: ["es2021", "chrome105", "safari15"] }';
  const lib = (...l) => ({ compilerOptions: { lib: l } });
  const bad = checkRuntimeBaseline({ viteConfig: vite, tsconfig: lib("ES2022", "DOM") });
  assert.equal(bad.length, 1);
  assert.ok(bad[0].includes("[RUNTIME_BASELINE]") && bad[0].includes("ES2022") && bad[0].includes("safari15"));
  assert.ok(checkRuntimeBaseline({ viteConfig: vite, tsconfig: lib("DOM") })[0]?.includes("names no ESyyyy"));
  assert.ok(checkRuntimeBaseline({ viteConfig: 'target: ["es2021"]', tsconfig: lib("ES2021") })[0]?.includes("no known safari"));
  assert.deepEqual(checkRuntimeBaseline({ viteConfig: vite, tsconfig: lib("ES2021", "DOM", "DOM.Iterable") }), []);
  assert.deepEqual(checkRuntimeBaseline({ viteConfig: vite.replace("safari15", "safari16"), tsconfig: lib("ES2023", "DOM") }), []);
});
