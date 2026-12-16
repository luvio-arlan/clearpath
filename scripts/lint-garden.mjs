import fs from "node:fs";
import path from "node:path";

/** Strip #[cfg(test)] tail from a Rust source file so static rules inspect production code only. */
export function prodRustBody(text) {
  const idx = text.search(/^\s*#\[cfg\(test\)\]/m);
  return idx >= 0 ? text.slice(0, idx) : text;
}

export function checkPopoverHardening({ tauriConf, rsSources }) {
  const failures = [];
  const popoverWin = tauriConf?.app?.windows?.find((w) => w.label === "popover");
  if (popoverWin?.acceptFirstMouse !== true) {
    failures.push(
      `[POPOVER_ACCEPT_FIRST_MOUSE] app/src-tauri/tauri.conf.json: 'popover' window must set "acceptFirstMouse": true.\n` +
        `  Why: macOS WryWebView inside a non-activating NSPanel swallows the first click unless acceptsFirstMouse returns YES.\n` +
        `  Fix: Keep "acceptFirstMouse": true on the "popover" window entry.`,
    );
  }

  for (const { rel, text } of rsSources) {
    const body = prodRustBody(text);
    if (body.includes("addGlobalMonitorForEventsMatchingMask") && !body.includes("should_dismiss_for_mouse_down")) {
      failures.push(
        `[MACOS_POPOVER_DISMISS_EXEMPT] ${rel}: addGlobalMonitorForEventsMatchingMask must gate dismiss via should_dismiss_for_mouse_down.\n` +
          `  Why: Unconditional global mouseDown dismiss eats tray popover button clicks whenever another app is active (v4.1.2-v4.2.1).\n` +
          `  Fix: Filter click coordinates, hit window, and StatusBar window through should_dismiss_for_mouse_down before dismissing.`,
      );
    }
    if (rel.startsWith("app/src-tauri/src/tray/")) {
      const lines = body.split("\n");
      lines.forEach((line, idx) => {
        if (line.trim().startsWith("//")) return;
        if (/\.set_focusable\s*\(/.test(line)) {
          const context = lines.slice(Math.max(0, idx - 6), idx + 1).join("\n");
          if (!/#\[cfg\(not\(target_os\s*=\s*"macos"\)\)\]/.test(context)) {
            failures.push(
              `[NO_TAO_SET_FOCUSABLE_ON_PANEL] ${rel}:${idx + 1}: set_focusable() called without #[cfg(not(target_os = "macos"))].\n` +
                `  Why: On macOS the popover isa is swizzled to ClearpathPopoverPanel; TaoWindow::set_focusable writes mismatched ivars.\n` +
                `  Fix: Gate interactive key-window focus via POPOVER_INTERACTIVE in platform/window.rs and guard set_focusable to non-macOS.`,
            );
          }
        }
      });
    }
  }
  return failures;
}

export function checkRustSafetyAndHygiene(rsSources) {
  const failures = [];
  for (const { rel, text } of rsSources) {
    const body = prodRustBody(text);
    const lines = body.split("\n");
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (trimmed.startsWith("//")) return;
      if (/^#!\[allow\([^)]*\bdead_code\b/.test(trimmed)) {
        failures.push(
          `[NO_CRATE_WIDE_ALLOW_DEAD_CODE] ${rel}:${idx + 1}: crate/module-wide #![allow(dead_code)] detected.\n` +
            `  Why: Module-wide dead_code suppression hides unused code and weakens clippy across the whole file.\n` +
            `  Fix: Use targeted item-level #[allow(dead_code)] with a brief reason, or delete the unused code.`,
        );
      }
      if (/\.accept\(\)\.await\s+else\s*\{\s*continue\s*;?\s*\}/.test(trimmed)) {
        failures.push(
          `[NO_SILENT_ACCEPT_SPIN] ${rel}:${idx + 1}: accept().await error loop continues without backoff (${trimmed}).\n` +
            `  Why: Persistent EMFILE/EBADF accept errors spin a Tokio worker at 100% CPU.\n` +
            `  Fix: Match Err(_) => { tokio::time::sleep(Duration::from_millis(50)).await; continue; }.`,
        );
      }
      if (/\[\s*[A-Za-z0-9_.]+\.len\(\)\s*-\s*[^\]]+\]/.test(trimmed) && !trimmed.includes("as_bytes")) {
        const nearby = lines.slice(Math.max(0, idx - 3), idx + 1).join("\n");
        if (!nearby.includes("is_char_boundary")) {
          failures.push(
            `[NO_UNSAFE_UTF8_TAIL_SLICE] ${rel}:${idx + 1}: raw byte-offset string slice using '.len() -' (${trimmed}).\n` +
              `  Why: Slicing UTF-8 &str by byte offset panics on multi-byte characters (e.g. Chinese subscription filenames).\n` +
              `  Fix: Guard with checked_sub + is_char_boundary(), or operate on .as_bytes() / .get().`,
          );
        }
      }
    });

    // Forbid raw tokio::spawn inside sync pub fn in app/src-tauri/src (outside tokio runtime panics).
    if (rel.startsWith("app/src-tauri/src/")) {
      let inSyncPubFn = false;
      let braceDepth = 0;
      lines.forEach((line, idx) => {
        const trimmed = line.trim();
        if (trimmed.startsWith("//")) return;
        if (!inSyncPubFn && /^pub(?:\([^)]*\))?\s+fn\b/.test(trimmed) && !/\basync\s+fn\b/.test(trimmed)) {
          inSyncPubFn = true;
          braceDepth = 0;
        }
        if (inSyncPubFn) {
          for (const ch of trimmed) {
            if (ch === "{") braceDepth++;
            else if (ch === "}") braceDepth--;
          }
          if (/\btokio::spawn\s*\(/.test(trimmed)) {
            failures.push(
              `[NO_SYNC_TOKIO_SPAWN] ${rel}:${idx + 1}: raw tokio::spawn() inside synchronous function.\n` +
                `  Why: tokio::spawn panics if invoked outside a Tokio runtime thread.\n` +
                `  Fix: Use tauri::async_runtime::spawn(...) instead.`,
            );
          }
          if (braceDepth <= 0 && trimmed.includes("}")) inSyncPubFn = false;
        }
      });
    }
  }
  return failures;
}

export function checkNavTabsParity({ workspaceTs, windowCommandsRs }) {
  const failures = [];
  const proxyMatch = workspaceTs.match(/const\s+PROXY_PAGES\s*=\s*\{([\s\S]*?)\}\s*as\s+const/);
  const hostMatch = workspaceTs.match(/const\s+HOST_PAGES\s*=\s*\[([\s\S]*?)\]\s*as\s+const/);
  const rustMatch = windowCommandsRs.match(/const\s+NAV_TABS\s*:\s*\[&str;\s*\d+\]\s*=\s*\[([\s\S]*?)\]/);
  if (!proxyMatch || !hostMatch || !rustMatch) return failures;

  const proxyTabs = [...proxyMatch[1].matchAll(/^\s*([a-z0-9_]+)\s*:/gm)].map((m) => m[1]).filter((t) => t !== "compose");
  const hostTabs = [...hostMatch[1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
  const expected = new Set([...proxyTabs, ...hostTabs, "wifi", "shield", "settings"]);
  const actual = new Set([...rustMatch[1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]));

  for (const tab of expected) {
    if (!actual.has(tab)) {
      failures.push(
        `[NAV_TABS_PARITY] app/src-tauri/src/window_commands.rs: NAV_TABS is missing frontend tab '${tab}'.\n` +
          `  Why: Missing tabs silently fall back when opened from the tray or deep-link.\n` +
          `  Fix: Add "${tab}" to NAV_TABS in app/src-tauri/src/window_commands.rs.`,
      );
    }
  }
  return failures;
}

const SWALLOWED_PROMISE = /\.catch\(\s*\(\s*\w*\s*\)\s*=>\s*(?:\{\s*\}|undefined|null)\s*\)/;
const SWALLOWED_BLOCK = /\bcatch\s*(?:\(\s*\w*\s*\))?\s*\{(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*(?:return;\s*)?\}/g;

function swallowedError(rel, line, what) {
  return (
    `[NO_SWALLOWED_ERROR] ${rel}:${line}: ${what}.\n` +
    `  Why: A swallowed failure leaves no trace in clearpath.log, so field bugs cannot be diagnosed.\n` +
    `  Fix: Use .catch(reportError("scope")) / .catch(recover("scope", fallback)) from lib/report.ts, or handle the error visibly in the catch block.`
  );
}

export function checkFrontendAsyncGuards(feSources) {
  const failures = [];
  for (const { rel, text } of feSources) {
    for (const m of text.matchAll(SWALLOWED_BLOCK)) {
      failures.push(swallowedError(rel, text.slice(0, m.index).split("\n").length, "empty catch block"));
    }
    text.split("\n").forEach((line, idx) => {
      const trimmed = line.trim();
      if (trimmed.startsWith("//")) return;
      if (SWALLOWED_PROMISE.test(trimmed)) failures.push(swallowedError(rel, idx + 1, `promise rejection discarded (${trimmed})`));
      if (/\bunlisten\.then\s*\(\s*\(?fn\)?\s*=>\s*fn\(\)\s*\)\s*;/.test(trimmed)) {
        failures.push(
          `[NO_UNCAUGHT_UNLISTEN] ${rel}:${idx + 1}: unlisten promise lacks .catch() (${trimmed}).\n` +
            `  Why: Rejecting event registration during unmount emits an unhandledRejection.\n` +
            `  Fix: Append .catch(reportError("unlisten")) to unlisten.then((fn) => fn()).`,
        );
      }
      if (/\bvoid\s+openUrl\s*\([^)]*\)\s*;/.test(trimmed)) {
        failures.push(
          `[NO_UNCAUGHT_OPENURL] ${rel}:${idx + 1}: fire-and-forget openUrl() lacks .catch() (${trimmed}).\n` +
            `  Why: OS URL opener errors surface as unhandled promise rejections.\n` +
            `  Fix: Validate https:// URL and append .catch(reportError("open-url")) (or await inside try/catch).`,
        );
      }
    });
  }
  return failures;
}

export function checkCleanWorkspace(rootDir) {
  const failures = [];
  const appDir = path.join(rootDir, "app");
  if (!fs.existsSync(appDir)) return failures;
  const stack = [appDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (["node_modules", "dist", "target", ".git"].includes(entry.name)) continue;
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      if (entry.name === ".claude") {
        const rel = path.relative(rootDir, full).split(path.sep).join("/");
        failures.push(
          `[NO_SCATTERED_CLAUDE_SCRATCH] ${rel}: untracked agent scratch directory inside app/.\n` +
            `  Why: Scattered .claude/.cc-writes directories pollute the project tree.\n` +
            `  Fix: Remove ${rel} (keep IDE config only at repository root .claude/ if needed).`,
        );
      } else {
        stack.push(full);
      }
    }
  }
  return failures;
}

const LAYER_RANK = { types: 0, lib: 1, hooks: 2, components: 3, views: 4 };
const STATIC_IMPORT = /(?:^|\n)\s*(?:import|export)\s(?:[^;"']*?\sfrom\s)?["']([^"']+)["']/g;
const DYNAMIC_IMPORT = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

function layerOf(rel) {
  return rel.match(/^app\/src\/(types|lib|hooks|components|views)\//)?.[1] ?? null;
}

/** 前端只能向下依赖（views → components → hooks → lib → types），静态 import 不得成环。 */
export function checkFrontendGraph(feSources) {
  const failures = [];
  const files = new Set(feSources.map((s) => s.rel));
  const resolve = (from, spec) => {
    if (!spec.startsWith(".")) return null;
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
    return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((c) => files.has(c)) ?? null;
  };
  const graph = new Map();
  for (const { rel, text } of feSources) {
    const deps = [];
    for (const [pattern, isStatic] of [
      [STATIC_IMPORT, true],
      [DYNAMIC_IMPORT, false],
    ]) {
      for (const m of text.matchAll(pattern)) {
        const to = resolve(rel, m[1]);
        if (!to) continue;
        if (isStatic) deps.push(to);
        const from = layerOf(rel);
        const target = layerOf(to);
        if (from && target && LAYER_RANK[target] > LAYER_RANK[from]) {
          failures.push(
            `[LAYER_DIRECTION] ${rel}: ${rel.slice("app/src/".length)} -> ${target} (${m[1]}).\n` +
              `  Why: Lower layers must stay reusable and testable without UI; upward imports drag React views into pure logic.\n` +
              `  Fix: Move the shared piece down (types/ or lib/), or pass it in as a parameter/callback. Order: views → components → hooks → lib → types.`,
          );
        }
      }
    }
    graph.set(rel, deps);
  }
  const state = new Map();
  const stack = [];
  const visit = (node) => {
    state.set(node, 1);
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      if (state.get(next) === 1) {
        const cycle = [...stack.slice(stack.indexOf(next)), next].map((r) => r.slice("app/src/".length));
        failures.push(
          `[NO_IMPORT_CYCLE] ${cycle.join(" -> ")}.\n` +
            `  Why: Import cycles make module init order fragile and stop modules from being understood or tested alone.\n` +
            `  Fix: Move the shared declarations into the lower module (or types/) so the edge points one way.`,
        );
      } else if (!state.has(next)) {
        visit(next);
      }
    }
    stack.pop();
    state.set(node, 2);
  };
  for (const node of graph.keys()) if (!state.has(node)) visit(node);
  return failures;
}

const PLATFORM_CFG = /#\[cfg\((?:target_os|windows|unix|(?:not|all|any)\(\s*(?:target_os|windows|unix))/g;
const PLATFORM_ADAPTER_DIR = "app/src-tauri/src/platform/";

/** 平台分支 `#[cfg(...)]` 只该长在 platform/ 适配层；其他文件按 ratchet 冻结数量，只降不升。 */
export function checkPlatformCfgRatchet(rsSources, ratchet) {
  const failures = [];
  const seen = new Set();
  for (const { rel, text } of rsSources) {
    if (rel.startsWith(PLATFORM_ADAPTER_DIR)) continue;
    const count = (prodRustBody(text).match(PLATFORM_CFG) ?? []).length;
    if (count === 0) continue;
    seen.add(rel);
    const allowed = ratchet[rel] ?? 0;
    if (count > allowed) {
      failures.push(
        `[PLATFORM_CFG_RATCHET] ${rel}: ${count} platform #[cfg] attributes, frozen at ${allowed}.\n` +
          `  Why: OS branches scattered through domain code are how macOS/Windows drift apart unnoticed.\n` +
          `  Fix: Put the OS-specific piece behind a function in ${PLATFORM_ADAPTER_DIR} and call it here.`,
      );
    } else if (count < allowed) {
      failures.push(
        `[PLATFORM_CFG_RATCHET] ${rel}: down to ${count} from ${allowed}.\n` +
          `  Why: The ratchet only tightens; a stale allowance lets new branches creep back in.\n` +
          `  Fix: Set "${rel}": ${count} in scripts/platform-cfg-ratchet.json.`,
      );
    }
  }
  for (const rel of Object.keys(ratchet)) {
    if (!seen.has(rel)) {
      failures.push(`[PLATFORM_CFG_RATCHET] ${rel}: listed in scripts/platform-cfg-ratchet.json but has no platform #[cfg].\n  Fix: Remove the entry.`);
    }
  }
  return failures;
}

const UNPINNED_TOOLCHAIN = [
  [
    /dtolnay\/rust-toolchain|actions-rs\/toolchain/,
    "Rust from a floating action",
    "run: rustup toolchain install --no-self-update (reads rust-toolchain.toml)",
  ],
  [/node-version:\s*["']?\d/, "a hard-coded Node version", "node-version-file: .node-version"],
  [/pnpm\/action-setup@[^\n]*\n\s+with:\n\s+version:/, "a hard-coded pnpm version", "omit 'version' so the action reads packageManager from package.json"],
];

/** CI 与本机的 Rust / Node / pnpm 版本只来自 rust-toolchain.toml、.node-version、package.json#packageManager。 */
export function checkToolchainPinned(workflows) {
  const failures = [];
  for (const { rel, text } of workflows) {
    for (const [pattern, what, fix] of UNPINNED_TOOLCHAIN) {
      if (pattern.test(text)) {
        failures.push(
          `[TOOLCHAIN_PINNED] ${rel}: installs ${what}.\n` +
            `  Why: A second version source drifts from the local one; a new upstream release then breaks CI or the release build on its own.\n` +
            `  Fix: ${fix}.`,
        );
      }
    }
  }
  return failures;
}

const TODO_MARKER = /\b(?:TODO|FIXME|XXX|HACK)\b/;

/** 发布线上不留 TODO / FIXME：要么现在做，要么写进 docs/ARCHITECTURE.md 待办迁移或 docs/DECISIONS.md 并说明理由。 */
export function checkNoTodoMarkers(sources) {
  const failures = [];
  for (const { rel, text } of sources) {
    text.split("\n").forEach((line, idx) => {
      if (TODO_MARKER.test(line)) {
        failures.push(
          `[NO_TODO_MARKERS] ${rel}:${idx + 1}: ${line.trim().slice(0, 80)}\n` +
            `  Why: Release builds must not ship known-unfinished work hidden in comments.\n` +
            `  Fix: Finish it, or record it in docs/ARCHITECTURE.md (待办迁移) or docs/DECISIONS.md with the reason and remove the marker.`,
        );
      }
    });
  }
  return failures;
}

// 各 Safari 大版本完整提供的 ES 年份内置 API（Safari 15.0 缺 Array#at、Object.hasOwn；16 起补齐 ES2023 数组方法；18 补齐 Object.groupBy）。
const ES_YEAR_BY_SAFARI = new Map([
  [15, 2021],
  [16, 2023],
  [17, 2023],
  [18, 2024],
]);

/** TS 的 lib 只声明构建目标里最老 Safari（= 最低 macOS 的 WKWebView）真正有的内置 API；esbuild 只降语法，不补 API。 */
export function checkRuntimeBaseline({ viteConfig, tsconfig }) {
  const safari = Number(/["']safari(\d+)/.exec(viteConfig)?.[1]);
  const allowed = ES_YEAR_BY_SAFARI.get(safari);
  if (allowed === undefined) {
    return [
      `[RUNTIME_BASELINE] app/vite.config.ts: build.target names no known safari version (got ${Number.isNaN(safari) ? "none" : safari}).\n` +
        `  Fix: Keep a "safariNN" entry in build.target and list its ES year in ES_YEAR_BY_SAFARI (scripts/lint-garden.mjs).`,
    ];
  }
  const libs = tsconfig.compilerOptions?.lib ?? [];
  const years = libs.map((lib) => Number(/^es(\d{4})$/i.exec(lib)?.[1])).filter((y) => Number.isFinite(y));
  const failures = [];
  if (years.length === 0) {
    failures.push(
      `[RUNTIME_BASELINE] app/tsconfig.json: compilerOptions.lib names no ESyyyy entry.\n  Fix: Set "lib": ["ES${allowed}", "DOM", "DOM.Iterable"].`,
    );
  }
  for (const year of years.filter((y) => y > allowed)) {
    failures.push(
      `[RUNTIME_BASELINE] app/tsconfig.json: lib ES${year} declares built-ins that safari${safari} (build.target) does not have.\n` +
        `  Why: esbuild lowers syntax but never polyfills methods; Object.hasOwn shipped in v7.0.0 and blanked the main window on WebKit < 15.4.\n` +
        `  Fix: Keep lib at ES${allowed} and use an older equivalent (arr[arr.length - 1], Map#has), or raise build.target and minimumSystemVersion together.`,
    );
  }
  return failures;
}
