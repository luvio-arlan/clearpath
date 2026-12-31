#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkCoreSpawn, checkHelperAllowlist } from "./lint-engine.mjs";
import { extractReleaseNotes } from "./release-manifest.mjs";
import {
  checkCleanWorkspace,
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAX_LINES = 680;
const SMALL_TEXT_MAX = 17;
const AGENTS_MAX_BYTES = 2500;
const AGENTS_MAX_LINES = 30;
const failures = [];

function walk(dir, exts) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "dist", "target", ".git"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, exts));
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

for (const manifest of ["app/src-tauri/Cargo.toml", "app/src-tauri/Cargo.lock"]) {
  const full = path.join(ROOT, manifest);
  if (!fs.existsSync(full)) continue;
  const content = fs.readFileSync(full, "utf8");
  if (/^\s*name\s*=\s*"keyring"/m.test(content) || /^\s*keyring\s*=/m.test(content)) {
    failures.push(
      `[KEYCHAIN_BAN] ${manifest}: forbidden 'keyring' dependency detected.\n` +
        `  Why: Unsigned / ad-hoc macOS builds trigger infinite Keychain prompts on polling.\n` +
        `  Fix: Store node credentials in app/src-tauri/src/storage/secrets.rs (~/.config/clearpath/secrets.json, 0600 + OnceLock cache).`,
    );
  }
}

const cssFiles = walk(path.join(ROOT, "app/src"), [".css"]);
const allCss = cssFiles.map((f) => fs.readFileSync(f, "utf8")).join("\n");
for (const file of cssFiles) {
  const count = fs.readFileSync(file, "utf8").split("\n").length;
  if (count > MAX_LINES) {
    failures.push(`[FILE_SIZE] ${rel(file)}: ${count} lines exceeds max ${MAX_LINES}.\n  Fix: Split cohesive stylesheets under app/src/styles/.`);
  }
}

const mappedBlackAlphas = new Set([...allCss.matchAll(/\[data-theme="titanium"\]\s+\.bg-black\\\/(\d+)/g)].map((m) => m[1]));

const feFiles = walk(path.join(ROOT, "app/src"), [".ts", ".tsx"]);

{
  const sources = [...cssFiles, ...feFiles].map((f) => [f, fs.readFileSync(f, "utf8")]);
  const defined = new Set();
  for (const [, text] of sources) {
    for (const m of text.matchAll(/(?:^|[\s{;"'])(--[\w-]+)["']?\s*:/g)) defined.add(m[1]);
  }
  for (const [file, text] of sources) {
    text.split("\n").forEach((line, idx) => {
      for (const m of line.matchAll(/var\((--[\w-]+)\s*\)/g)) {
        if (!defined.has(m[1])) {
          failures.push(
            `[NO_UNDEFINED_CSS_VAR] ${rel(file)}:${idx + 1}: '${m[1]}' is used without fallback but never defined.\n` +
              `  Why: An undefined custom property silently falls back to currentColor/initial (e.g. black row dividers).\n` +
              `  Fix: Use a token from app/src/styles/{palette,tokens,liquid-glass}.css (e.g. 'divide-hairline').`,
          );
        }
      }
    });
  }
}

const escapeHatchRe = /\b(as\s+any|as\s+never|as\s+unknown\s+as)\b|@ts-ignore|@ts-expect-error/;
const rawInvokeRe = /from\s+["']@tauri-apps\/api\/core["']/;
const chartEngineRe = /from\s+["'][./]*(?:lib\/)?chartPath(?:\.ts)?["']|\b(?:buildSmoothPath|curveYAt)\(|<polyline\b|[`"'][^`"']*\b[CQSTcqst] \$\{/;
const chartEngineHome = (r) => r.startsWith("app/src/components/charts/") || /^app\/src\/lib\/(?:timeSeries|chartPath)(?:\.test)?\.ts$/.test(r);
const smallTextRe = /text-\[(?:[0-9](?:\.\d+)?|10(?:\.5)?)px\]/g;
let smallTextCount = 0;
const subscribedEvents = new Map();

for (const file of feFiles) {
  const text = fs.readFileSync(file, "utf8");
  smallTextCount += (text.match(smallTextRe) ?? []).length;
  const lines = text.split("\n");
  const r = rel(file);

  if (lines.length > MAX_LINES) {
    failures.push(
      `[FILE_SIZE] ${r}: ${lines.length} lines exceeds max ${MAX_LINES}.\n  Fix: Split cohesive responsibilities into focused modules under app/src/.`,
    );
  }

  for (const m of text.matchAll(/subscribeEvent(?:<[^()]*>)?\(\s*"((?:cockpit|engine):\/\/[a-z0-9-]+)"/g)) {
    subscribedEvents.set(m[1], r);
  }

  lines.forEach((line, idx) => {
    if (escapeHatchRe.test(line)) {
      failures.push(
        `[TS_ESCAPE_HATCH] ${r}:${idx + 1}: forbidden TypeScript escape hatch (${line.trim()}).\n` +
          `  Fix: Use explicit types from app/src/types/telemetry.ts or proper type narrowing.`,
      );
    }
    const cls = line.match(/className=\{?["`]([^"`]*)/)?.[1] ?? "";
    if (/\bh-(?:full|screen)\b/.test(cls) && /\bflex-col\b/.test(cls) && /\bjustify-(?:between|around|evenly)\b/.test(cls)) {
      failures.push(
        `[NO_STRETCHED_STACK] ${r}:${idx + 1}: full-height flex-col container distributes leftover height as gaps.\n` +
          `  Why: Fixed-size windows/panels then show random empty bands between cards (v1.6.0 tray popovers).\n` +
          `  Fix: Use 'gap-*' spacing; let one region absorb height ('flex-1 min-h-0') or pin the last row with 'mt-auto'.`,
      );
    }
    if (!chartEngineHome(r) && chartEngineRe.test(line)) {
      failures.push(
        `[CHART_ENGINE_ONLY] ${r}:${idx + 1}: hand-rolled curve path outside the shared chart engine.\n` +
          `  Why: Three separate chart implementations drifted apart (index-based x jumping per poll, Catmull-Rom loops, labels over curves).\n` +
          `  Fix: Render curves with components/charts/TimeSeriesChart (or a preset in components/charts/); put pure geometry in lib/timeSeries.ts.`,
      );
    }
    if (r.endsWith(".tsx") && /<select\b/.test(line)) {
      failures.push(
        `[NO_NATIVE_SELECT] ${r}:${idx + 1}: native <select> element detected.\n` +
          `  Why: Native selects break Liquid Glass styling and floating positioning across platforms.\n` +
          `  Fix: Use Select from app/src/components/ui/Select.tsx.`,
      );
    }
    if (r !== "app/src/lib/tauri.ts" && rawInvokeRe.test(line)) {
      failures.push(
        `[IPC_BOUNDARY] ${r}:${idx + 1}: direct '@tauri-apps/api/core' import outside facade.\n` +
          `  Fix: Add a typed method to 'api' in app/src/lib/tauri.ts and call it from there.`,
      );
    }
    if (/钥匙串|Keychain/i.test(line)) {
      failures.push(
        `[STALE_KEYCHAIN_COPY] ${r}:${idx + 1}: UI references OS Keychain.\n` +
          `  Fix: Describe actual local 0600 credential storage (~/.config/clearpath/secrets.json).`,
      );
    }
    if (/\?\?\s*["']\d+\.\d+\.\d+["']/.test(line)) {
      failures.push(
        `[NO_HARDCODED_APP_VERSION] ${r}:${idx + 1}: hardcoded fallback app version literal (${line.trim()}).\n` +
          `  Why: Hardcoded version fallbacks drift silently across releases.\n` +
          `  Fix: Import 'pkg' from '../../package.json' and use 'pkg.version' as the single source of truth.`,
      );
    }
    for (const m of line.matchAll(/\bbg-black\/(\d+)\b/g)) {
      const alpha = m[1];
      if (!mappedBlackAlphas.has(alpha) && Number(alpha) <= 50) {
        failures.push(
          `[TITANIUM_SURFACE_PARITY] ${r}:${idx + 1}: 'bg-black/${alpha}' has no [data-theme="titanium"] override in app/src/**/*.css.\n` +
            `  Why: Unmapped dark translucent fills turn into muddy gray boxes in Titanium light theme.\n` +
            `  Fix: Use a mapped surface token (e.g. bg-black/25 or bg-black/30) or add a [data-theme="titanium"] override in app/src/styles/titanium.css.`,
        );
      }
    }
  });
}

if (smallTextCount > SMALL_TEXT_MAX) {
  failures.push(
    `[SMALL_TEXT_RATCHET] app/src: ${smallTextCount} uses of sub-11px text exceed ratchet ${SMALL_TEXT_MAX}.\n` +
      `  Why: AGENTS.md UI rules forbid small-print pile-ups; secondary text should be >= 11px.\n` +
      `  Fix: Use text-[11px]+ or move the detail into a title tooltip.`,
  );
}

const rsFiles = walk(path.join(ROOT, "app/src-tauri/src"), [".rs"]);
const BLOCKING_FS_ALLOWED = (r) => r.startsWith("app/src-tauri/src/storage/") || r === "app/src-tauri/src/platform/fs_sec.rs";
const SSH_BUILDER = "app/src-tauri/src/ssh.rs";
const PROCESS_HELPER = "app/src-tauri/src/platform/process.rs";
const HTTP_HELPER = "app/src-tauri/src/platform/http.rs";
const emittedEvents = new Map();

for (const file of rsFiles) {
  const text = fs.readFileSync(file, "utf8");
  const lines = text.split("\n");
  const r = rel(file);

  if (lines.length > MAX_LINES) {
    failures.push(
      `[FILE_SIZE] ${r}: ${lines.length} lines exceeds max ${MAX_LINES}.\n` +
        `  Fix: Extract cohesive responsibilities into a dedicated module under app/src-tauri/src/.`,
    );
  }

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("//")) return;

    for (const m of line.matchAll(/"((?:cockpit|engine):\/\/[a-z0-9-]+)"/g)) {
      emittedEvents.set(m[1], `${r}:${idx + 1}`);
    }

    if (!BLOCKING_FS_ALLOWED(r) && /\bstd::fs\b/.test(line)) {
      failures.push(
        `[NO_BLOCKING_FS_IN_HOT_ASYNC] ${r}:${idx + 1}: blocking 'std::fs' in hot async path (${trimmed}).\n` +
          `  Why: Synchronous disk I/O stalls Tokio worker threads during polling/watching.\n` +
          `  Fix: Use 'tokio::fs' or offload storage calls via 'tokio::task::spawn_blocking'.`,
      );
    }

    if (r !== PROCESS_HELPER && /\bCommand::new\(/.test(line)) {
      failures.push(
        `[NO_RAW_COMMAND_NEW] ${r}:${idx + 1}: raw 'Command::new(' outside ${PROCESS_HELPER}.\n` +
          `  Why: Unwrapped subprocesses flash console windows on Windows (missing CREATE_NO_WINDOW).\n` +
          `  Fix: Use 'platform::process::silent_command' (or 'silent_std_command') from ${PROCESS_HELPER}.`,
      );
    }

    if (r !== HTTP_HELPER && /\b(?:Client::builder|ClientBuilder::new|Client::new)\(\)/.test(line)) {
      failures.push(
        `[NO_RAW_HTTP_CLIENT] ${r}:${idx + 1}: raw reqwest client construction outside ${HTTP_HELPER}.\n` +
          `  Why: hyper's 16KB HTTP/2 header cap silently resets Google/Gemini responses (30KB+ headers).\n` +
          `  Fix: Start from 'crate::platform::http::client_builder()'.`,
      );
    }

    if (r !== SSH_BUILDER && r !== PROCESS_HELPER && /(?:Command::new|silent_(?:std_)?command)\(\s*"ssh"\s*\)/.test(line)) {
      failures.push(
        `[SSH_BUILDER_ONLY] ${r}:${idx + 1}: direct ssh command construction outside ${SSH_BUILDER}.\n` +
          `  Why: Only the central builder validates host/user/port and inserts '--' before destination.\n` +
          `  Fix: Use 'ssh::command(node, SshMode::..., &extra_args, remote_cmd)' from ${SSH_BUILDER}.`,
      );
    }

    if (/danger_accept_invalid_certs\s*\(\s*true\s*\)/.test(line)) {
      failures.push(
        `[NO_DANGER_INVALID_CERTS] ${r}:${idx + 1}: disabled TLS certificate verification.\n` +
          `  Why: Accepting arbitrary TLS certificates exposes authenticated requests to MITM.\n` +
          `  Fix: Keep TLS verification enabled or route panel API over SSH local forwarding.`,
      );
    }

    if (/\bmpsc::channel\b/.test(line) || /\buse\s+std::sync::mpsc::\{[^}]*\bchannel\b/.test(line)) {
      failures.push(
        `[NO_UNBOUNDED_MPSC] ${r}:${idx + 1}: unbounded std::sync::mpsc::channel detected.\n` +
          `  Why: Unbounded channels can grow without limit under error storms.\n` +
          `  Fix: Use bounded std::sync::mpsc::sync_channel(...) with try_send.`,
      );
    }

    if (line.includes("/tmp/nisp-")) {
      failures.push(
        `[NO_SHARED_TMP_CONTROL_PATH] ${r}:${idx + 1}: shared /tmp SSH ControlPath fallback detected.\n` +
          `  Why: Shared /tmp paths risk symlink or socket collisions on multi-user systems.\n` +
          `  Fix: Keep ControlPath inside user-private config_dir or disable ControlMaster when too long.`,
      );
    }

    if (line.includes("Library/Application Support")) {
      const inPlatform = r.startsWith("app/src-tauri/src/platform/");
      const inMihomo = r.startsWith("app/src-tauri/src/mihomo/");
      const nearby = lines.slice(Math.max(0, idx - 25), idx + 1).join("\n");
      const hasMacCfg = /#\[cfg\(target_os\s*=\s*"macos"\)\]/.test(nearby);
      if (!inPlatform && !(inMihomo && hasMacCfg)) {
        failures.push(
          `[NO_HARDCODED_OS_PATH] ${r}:${idx + 1}: hardcoded macOS path 'Library/Application Support'.\n` +
            `  Why: Hardcoded OS paths break Windows portability.\n` +
            `  Fix: Move OS-specific paths into app/src-tauri/src/platform/ or guard with #[cfg(target_os = "macos")].`,
        );
      }
    }

    if (/\bactivateIgnoringOtherApps\b/.test(line)) {
      failures.push(
        `[NO_POPOVER_ACTIVATE] ${r}:${idx + 1}: activateIgnoringOtherApps detected (${trimmed}).\n` +
          `  Why: Activating the app for tray popovers pushes the menu bar item into macOS overflow on notched screens.\n` +
          `  Fix: Keep the popover as a non-activating NSPanel in app/src-tauri/src/platform/window.rs.`,
      );
    }

    if (/\.emit\(\s*"cockpit:\/\/(telemetry|carrier-quality-updated)"/.test(line)) {
      failures.push(
        `[NO_GLOBAL_TELEMETRY_BROADCAST] ${r}:${idx + 1}: global telemetry emit detected (${trimmed}).\n` +
          `  Why: Broadcasting periodic telemetry wakes hidden WebViews and wastes CPU/battery.\n` +
          `  Fix: Call 'state::emit_to_visible_windows(app, ...)' in app/src-tauri/src/state.rs.`,
      );
    }
  });
}

const helperRsFiles = walk(path.join(ROOT, "app/helper/src"), [".rs"]);
for (const file of helperRsFiles) {
  const count = fs.readFileSync(file, "utf8").split("\n").length;
  if (count > MAX_LINES) {
    failures.push(
      `[FILE_SIZE] ${rel(file)}: ${count} lines exceeds max ${MAX_LINES}.\n` +
        `  Fix: Extract cohesive responsibilities into a dedicated module under app/helper/src/.`,
    );
  }
}
const engineRsSources = [...rsFiles, ...helperRsFiles].map((f) => ({ rel: rel(f), text: fs.readFileSync(f, "utf8") }));
const feSources = feFiles.map((f) => ({ rel: rel(f), text: fs.readFileSync(f, "utf8") }));
failures.push(
  ...checkHelperAllowlist(engineRsSources),
  ...checkCoreSpawn(engineRsSources),
  ...checkRustSafetyAndHygiene(engineRsSources),
  ...checkFrontendAsyncGuards(feSources),
  ...checkFrontendGraph(feSources),
  ...checkNoTodoMarkers([...engineRsSources, ...feSources]),
  ...checkPlatformCfgRatchet(engineRsSources, JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/platform-cfg-ratchet.json"), "utf8"))),
  ...checkCleanWorkspace(ROOT),
  ...checkToolchainPinned(walk(path.join(ROOT, ".github/workflows"), [".yml", ".yaml"]).map((f) => ({ rel: rel(f), text: fs.readFileSync(f, "utf8") }))),
  ...checkRuntimeBaseline({
    viteConfig: fs.readFileSync(path.join(ROOT, "app/vite.config.ts"), "utf8"),
    tsconfig: JSON.parse(fs.readFileSync(path.join(ROOT, "app/tsconfig.json"), "utf8")),
  }),
);

const tauriTsPath = path.join(ROOT, "app/src/lib/tauri.ts");
const rustLibPath = path.join(ROOT, "app/src-tauri/src/lib.rs");
if (fs.existsSync(tauriTsPath) && fs.existsSync(rustLibPath)) {
  const tsText = fs.readFileSync(tauriTsPath, "utf8");
  const rsText = fs.readFileSync(rustLibPath, "utf8");
  const handlerMatch = rsText.match(/generate_handler!\[([\s\S]*?)\]/);
  const registeredCmds = new Set(
    handlerMatch
      ? handlerMatch[1]
          .split(",")
          .map((s) => s.trim().replace(/^commands::/, ""))
          .filter(Boolean)
      : [],
  );

  const invokedCmds = new Set([...tsText.matchAll(/invoke\("([a-z0-9_]+)"/g)].map((m) => m[1]));
  for (const cmd of invokedCmds) {
    if (!registeredCmds.has(cmd)) {
      failures.push(
        `[IPC_CONTRACT_PARITY] app/src/lib/tauri.ts invokes '${cmd}' which is missing from tauri::generate_handler![] in app/src-tauri/src/lib.rs.\n` +
          `  Fix: Register 'commands::${cmd}' in app/src-tauri/src/lib.rs or fix the command name in app/src/lib/tauri.ts.`,
      );
    }
  }
  for (const cmd of registeredCmds) {
    if (!invokedCmds.has(cmd)) {
      failures.push(
        `[IPC_DEAD_COMMAND] app/src-tauri/src/lib.rs registers 'commands::${cmd}' but app/src/lib/tauri.ts never invokes it.\n` +
          `  Why: Unused IPC commands widen the WebView attack surface and drift silently.\n` +
          `  Fix: Add a typed method to 'api' in app/src/lib/tauri.ts, or remove the command from generate_handler![].`,
      );
    }
  }
}

for (const [ev, src] of subscribedEvents) {
  if (!emittedEvents.has(ev)) {
    failures.push(
      `[EVENT_CONTRACT_PARITY] ${src} subscribes to '${ev}' but no Rust source emits it.\n` +
        `  Fix: Emit '${ev}' via app.emit / state::emit_to_visible_windows, or remove the dead subscription.`,
    );
  }
}
for (const [ev, src] of emittedEvents) {
  if (!subscribedEvents.has(ev)) {
    failures.push(
      `[EVENT_CONTRACT_PARITY] ${src} emits '${ev}' but no frontend file subscribes to it.\n` +
        `  Fix: Subscribe in app/src/ via subscribeEvent("${ev}", ...) or remove the dead emit.`,
    );
  }
}

const tauriConf = JSON.parse(fs.readFileSync(path.join(ROOT, "app/src-tauri/tauri.conf.json"), "utf8"));
failures.push(
  ...checkPopoverHardening({ tauriConf, rsSources: engineRsSources }),
  ...checkNavTabsParity({
    workspaceTs: fs.readFileSync(path.join(ROOT, "app/src/lib/workspace.ts"), "utf8"),
    windowCommandsRs: fs.readFileSync(path.join(ROOT, "app/src-tauri/src/window_commands.rs"), "utf8"),
  }),
);
const csp = tauriConf?.app?.security?.csp;
const scriptSrc = typeof csp === "string" ? csp : (csp?.["script-src"] ?? csp?.["default-src"] ?? "");
if (!csp || /unsafe-inline|unsafe-eval/.test(scriptSrc)) {
  failures.push(
    `[CSP_REQUIRED] app/src-tauri/tauri.conf.json: app.security.csp must be set and script-src must not allow 'unsafe-inline'/'unsafe-eval'.\n` +
      `  Fix: Restore the object CSP with script-src 'self' and connect-src 'ipc: http://ipc.localhost'.`,
  );
}

for (const doc of [
  "SKILL.md",
  ...walk(path.join(ROOT, "references"), [".md", ".conf", ".yaml"]).map(rel),
  ...walk(path.join(ROOT, "scripts"), [".sh"]).map(rel),
]) {
  const full = path.join(ROOT, doc);
  if (!fs.existsSync(full)) continue;
  fs.readFileSync(full, "utf8")
    .split("\n")
    .forEach((line, idx) => {
      if (/^\s*(echo\s+["']?)?options\b.*\brotate\b/.test(line)) {
        failures.push(
          `[NO_RESOLV_ROTATE] ${doc}:${idx + 1}: resolv.conf template uses 'rotate' (${line.trim()}).\n` +
            `  Fix: Probe upstreams first, keep only reachable ones in order, and use 'options timeout:1 attempts:2'.`,
        );
      }
    });
}

const lockVer = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/engine-lock.json"), "utf8"))?.mihomo?.version;
const notices = fs.readFileSync(path.join(ROOT, "THIRD_PARTY_NOTICES.md"), "utf8");
if (lockVer && (!notices.includes(`Version: ${lockVer}`) || !notices.includes(`/tree/${lockVer}`))) {
  failures.push(`[NOTICE_VERSION_PARITY] THIRD_PARTY_NOTICES.md must match scripts/engine-lock.json mihomo.version (${lockVer}).`);
}

const pkgJson = fs.readFileSync(path.join(ROOT, "app/package.json"), "utf8");
const { version: pkgVer, description } = JSON.parse(pkgJson);
const tauriVer = tauriConf.version;
const cargoToml = fs.readFileSync(path.join(ROOT, "app/src-tauri/Cargo.toml"), "utf8");
const cargoVer = cargoToml.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
if (!description?.includes("Apple Silicon") || cargoToml.match(/^description\s*=\s*"([^"]+)"/m)?.[1] !== description) {
  failures.push("[PACKAGE_DESCRIPTION] Align the Apple Silicon description in app/package.json and app/src-tauri/Cargo.toml.");
}
const helperToml = path.join(ROOT, "app/helper/Cargo.toml");
if (fs.existsSync(helperToml) && !/^version\.workspace\s*=\s*true/m.test(fs.readFileSync(helperToml, "utf8"))) {
  failures.push(
    `[VERSION_PARITY] app/helper/Cargo.toml must inherit 'version.workspace = true' from app/src-tauri/Cargo.toml.\n` +
      `  Why: The app compares the installed helper version with its own to offer a service update.`,
  );
}
if (!(pkgVer && tauriVer && cargoVer && pkgVer === tauriVer && tauriVer === cargoVer)) {
  failures.push(
    `[VERSION_PARITY] Version mismatch: package.json=${pkgVer}, Cargo.toml=${cargoVer}, tauri.conf.json=${tauriVer}.\n` +
      `  Fix: Align 'version' across app/package.json, app/src-tauri/Cargo.toml, and app/src-tauri/tauri.conf.json.`,
  );
}

const changelogPath = path.join(ROOT, "CHANGELOG.md");
const changelog = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, "utf8") : "";
try {
  extractReleaseNotes(changelog, pkgVer);
} catch {
  failures.push(
    `[CHANGELOG_PARITY] Missing or empty '## v${pkgVer}' section.\n` + `  Fix: Add the release notes under '## v${pkgVer} — <date>' in CHANGELOG.md.`,
  );
}

const ciPath = path.join(ROOT, ".github/workflows/ci.yml");
const ciText = fs.existsSync(ciPath) ? fs.readFileSync(ciPath, "utf8") : "";
if (!ciText.includes("runs-on: macos-15") || /windows-latest|macos-\d+-intel/.test(ciText) || !ciText.includes("bash scripts/check.sh")) {
  failures.push("[MAC_CI_PARITY] CI must run the full quality gate on Apple Silicon.");
}

const releasePath = path.join(ROOT, ".github/workflows/release-app.yml");
const releaseText = fs.existsSync(releasePath)
  ? fs
      .readFileSync(releasePath, "utf8")
      .replace(/\r\n/g, "\n")
      .replace(/^\s*#.*$/gm, "")
  : "";
const releaseJobs = Object.fromEntries(Array.from(releaseText.matchAll(/^ {2}([\w-]+):\n((?: {4}[^\n]*\n|\n)*)/gm), (m) => [m[1], m[2]]));
const quality = releaseJobs["quality-gate"] ?? "";
const preflight = releaseJobs["preflight"] ?? "";
const ciWait = releaseJobs["ci-wait"] ?? "";
const build = releaseJobs["build-bundles"] ?? "";
const draft = releaseJobs["draft-release"] ?? "";

const publish = releaseJobs["publish-release"] ?? "";
const buildRows = build.split(/^\s*- name: /m).slice(1);
const macArmRow = buildRows.find((row) => row.startsWith("darwin-aarch64\n")) ?? "";
const releaseGateOk =
  quality.includes("runs-on: macos-15") &&
  quality.includes("run: node scripts/check.mjs") &&
  quality.includes("if: needs.preflight.outputs.ci == 'none'") &&
  preflight.includes("actions/workflows/ci.yml/runs?head_sha=$GITHUB_SHA") &&
  ciWait.includes("if: needs.preflight.outputs.ci == 'pending'") &&
  ciWait.includes("node scripts/ci-retry.mjs wait");
const releaseBuildOk =
  // biome-ignore lint/suspicious/noTemplateCurlyInString: 这里匹配的是 GitHub Actions 表达式原文
  build.includes("runs-on: ${{ matrix.os }}") &&
  macArmRow.includes("os: macos-15") &&
  macArmRow.includes('targets: "aarch64-apple-darwin"') &&
  !/windows-latest|x86_64|darwin-x64|--bundles nsis|setup\.exe|Rosetta/.test(releaseText) &&
  build.includes("node scripts/seal-macos.mjs") &&
  build.includes("tauri signer sign --app-version") &&
  build.includes("codesign --verify --deep --strict") &&
  build.includes("node scripts/verify-bundle.mjs") &&
  build.includes("node scripts/smoke.mjs --size-only") &&
  !releaseJobs.smoke &&
  build.includes("node scripts/smoke.mjs --runs 3 --verify-sums") &&
  build.includes("dmg_sha256:") &&
  /tauri build [^\n]*--target "\$target"/.test(build);
const releasePublishOk =
  draft.includes("needs: [preflight, ci-wait, quality-gate, build-bundles]") &&
  draft.includes("needs.build-bundles.result == 'success'") &&
  ["ci-wait", "quality-gate"].every((job) => draft.includes(`contains(fromJSON('["success","skipped"]'), needs.${job}.result)`)) &&
  draft.includes("node scripts/release-manifest.mjs assemble") &&
  draft.includes("--draft") &&
  !/--draft=false/.test(draft) &&
  draft.includes("needs.build-bundles.outputs.dmg_sha256") &&
  // biome-ignore lint/suspicious/noTemplateCurlyInString: 匹配工作流中的 Bash 变量。
  draft.includes('grep -Fxq "$DMG_SHA256  Clearpath_${VERSION}_aarch64.dmg" release-out/SHA256SUMS.txt') &&
  publish.includes("needs: [preflight, draft-release]") &&
  publish.includes("needs.draft-release.result == 'success'") &&
  publish.includes("--draft=false") &&
  publish.includes("run: node scripts/release-manifest.mjs verify-live");
if (!releaseGateOk || !releaseBuildOk || !releasePublishOk || /releaseDraft:\s*["']?false/i.test(releaseText)) {
  failures.push(
    `[RELEASE_WORKFLOW_PARITY] .github/workflows/release-app.yml must gate Apple Silicon (reuse main CI, wait for it, or run the gate) and smoke-test the Apple Silicon installer on its build runner, match its checksum before drafting and only then publish.\n` +
      `  Fix: Keep preflight CI lookup + ci-wait/quality-gate fallback, only the darwin-aarch64 build, and centralized manifest assembly/live check; remove parallel releaseDraft: false.`,
  );
}

const pkgTestScript = JSON.parse(pkgJson).scripts?.test ?? "";
if (!pkgTestScript.includes("node --test") || !pkgTestScript.includes("src/**/*.test.ts")) {
  failures.push(
    `[TEST_DISCOVERY] app/package.json 'test' script must run 'node --test' globbing "src/**/*.test.ts" (found: ${pkgTestScript}).\n` +
      `  Fix: Use 'node --test --experimental-strip-types "src/**/*.test.ts"'.`,
  );
}

const budgetPath = path.join(ROOT, "app/budget.json");
if (!fs.existsSync(budgetPath)) {
  failures.push(`[BUDGET_CONFIG_REQUIRED] app/budget.json missing.\n` + `  Fix: Declare bundle entry budgets in app/budget.json for scripts/check-budget.mjs.`);
}

const guide = path.join(ROOT, "llms.txt");
// Local fragments are checked against the actual handbook headings in docs.test.mjs.
const links = fs.existsSync(guide) ? [...fs.readFileSync(guide, "utf8").matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1].split("#", 1)[0]) : [];
for (const entry of new Set(["AGENTS.md", ...links])) {
  if (!links.includes(entry) || !fs.existsSync(path.join(ROOT, entry))) {
    failures.push(`[AGENT_LINK] llms.txt: missing local reference '${entry}'. Fix the path or update the task map.`);
  }
}
const audit = fs.readFileSync(path.join(ROOT, "scripts/check-advisories.sh"), "utf8");
if (
  !/^"[^"\n]*cargo-audit" audit --deny warnings --file app\/src-tauri\/Cargo\.lock$/m.test(audit) ||
  ![ciText, quality].every((job) => /^ +run: bash scripts\/check-advisories\.sh$/m.test(job))
) {
  failures.push("[AUDIT_GATE] Keep cargo-audit --deny warnings in scripts/check-advisories.sh and run it in CI and release fallback.");
}

const agentsPath = path.join(ROOT, "AGENTS.md");
if (fs.existsSync(agentsPath)) {
  const bytes = fs.statSync(agentsPath).size;
  const lines = fs.readFileSync(agentsPath, "utf8").trimEnd().split("\n").length;
  if (lines > AGENTS_MAX_LINES) {
    failures.push(
      `[AGENTS_PROSE_BUDGET] AGENTS.md is ${lines} lines (max ${AGENTS_MAX_LINES}).\n` +
        `  Why: AGENTS.md is the entry point, not the rulebook; long prose drifts from code and buries the boundaries.\n` +
        `  Fix: Turn the rule into a lint-arch/lint-garden check, or move judgment to docs/ARCHITECTURE.md, docs/policy.md or docs/design/.`,
    );
  }
  if (bytes > AGENTS_MAX_BYTES) {
    failures.push(
      `[AGENTS_PROSE_BUDGET] AGENTS.md is ${bytes} bytes (max ${AGENTS_MAX_BYTES}).\n` +
        `  Why: Bloated prose rules waste agent context and drift from code.\n` +
        `  Fix: Compile enforceable rules into scripts/lint-arch.mjs or tests, and delete code-restating prose.`,
    );
  }
}
if (fs.existsSync(path.join(ROOT, ".github/copilot-instructions.md"))) {
  failures.push(
    `[NO_DUPLICATE_RULES] .github/copilot-instructions.md duplicates AGENTS.md.\n` +
      `  Fix: Remove .github/copilot-instructions.md and keep AGENTS.md as the single rule source.`,
  );
}

const forbiddenSecretFiles = walk(ROOT, [".key", ".pem", "secrets.json", "nodes.json", "intel_keys.json", "webdav.json"]);
for (const file of forbiddenSecretFiles) {
  failures.push(
    `[NO_TRACKED_SECRETS] ${rel(file)}: sensitive credential or private key file found in repository.\n` +
      `  Fix: Remove the file from the repository and store it under ~/.config/clearpath/ or ~/.ssh/.`,
  );
}

if (failures.length > 0) {
  console.error(`lint-arch failed with ${failures.length} violation(s):\n\n${failures.join("\n\n")}`);
  process.exit(1);
}

console.log(
  `lint-arch PASS (${feFiles.length} TS/TSX, ${cssFiles.length} CSS, ${rsFiles.length + helperRsFiles.length} Rust, ${smallTextCount}/${SMALL_TEXT_MAX} sub-11px, v${pkgVer}, 0 violations)`,
);
