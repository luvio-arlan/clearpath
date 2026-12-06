#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAX_LINES = 680; // ratchet: only ever lower (800 before v1.0)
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
        `  Fix: Store node credentials in app/src-tauri/src/storage/secrets.rs (~/.config/clearpath/secrets.json, 0600 + OnceLock cache).`
    );
  }
}

const feFiles = walk(path.join(ROOT, "app/src"), [".ts", ".tsx"]);
const escapeHatchRe = /\b(as\s+any|as\s+never|as\s+unknown\s+as)\b|@ts-ignore|@ts-expect-error/;
const rawInvokeRe = /from\s+["']@tauri-apps\/api\/core["']/;
const titaniumCssPath = path.join(ROOT, "app/src/index.css");
const titaniumCss = fs.existsSync(titaniumCssPath) ? fs.readFileSync(titaniumCssPath, "utf8") : "";
const mappedBlackAlphas = new Set(
  [...titaniumCss.matchAll(/\[data-theme="titanium"\]\s+\.bg-black\\\/(\d+)/g)].map((m) => m[1])
);

// Ratchet: sub-11px text is the "small-print pile-up" the UI rules forbid; the count may only go down.
const SMALL_TEXT_MAX = 50;
const smallTextRe = /text-\[10(?:\.5)?px\]/g;
let smallTextCount = 0;

for (const file of feFiles) {
  const text = fs.readFileSync(file, "utf8");
  smallTextCount += (text.match(smallTextRe) ?? []).length;
  const lines = text.split("\n");
  const r = rel(file);

  if (lines.length > MAX_LINES) {
    failures.push(
      `[FILE_SIZE] ${r}: ${lines.length} lines exceeds max ${MAX_LINES}.\n` +
        `  Fix: Split cohesive responsibilities into focused modules under app/src/.`
    );
  }

  lines.forEach((line, idx) => {
    if (escapeHatchRe.test(line)) {
      failures.push(
        `[TS_ESCAPE_HATCH] ${r}:${idx + 1}: forbidden TypeScript escape hatch (${line.trim()}).\n` +
          `  Fix: Use explicit types from app/src/types/telemetry.ts or proper type narrowing.`
      );
    }
    if (r !== "app/src/lib/tauri.ts" && rawInvokeRe.test(line)) {
      failures.push(
        `[IPC_BOUNDARY] ${r}:${idx + 1}: direct '@tauri-apps/api/core' import outside facade.\n` +
          `  Fix: Add a typed method to 'api' in app/src/lib/tauri.ts and call it from there.`
      );
    }
    if (/钥匙串|Keychain/i.test(line)) {
      failures.push(
        `[STALE_KEYCHAIN_COPY] ${r}:${idx + 1}: UI references OS Keychain.\n` +
          `  Fix: Describe actual local 0600 credential storage (~/.config/clearpath/secrets.json).`
      );
    }
    if (/\?\?\s*["']\d+\.\d+\.\d+["']/.test(line)) {
      failures.push(
        `[NO_HARDCODED_APP_VERSION] ${r}:${idx + 1}: hardcoded fallback app version literal (${line.trim()}).\n` +
          `  Why: Hardcoded version fallbacks drift silently across releases.\n` +
          `  Fix: Import 'pkg' from '../../package.json' and use 'pkg.version' as the single source of truth.`
      );
    }
    for (const m of line.matchAll(/\bbg-black\/(\d+)\b/g)) {
      const alpha = m[1];
      if (!mappedBlackAlphas.has(alpha) && Number(alpha) <= 50) {
        failures.push(
          `[TITANIUM_SURFACE_PARITY] ${r}:${idx + 1}: 'bg-black/${alpha}' has no [data-theme="titanium"] override in app/src/index.css.\n` +
            `  Why: Unmapped dark translucent fills turn into muddy gray boxes in Titanium light theme.\n` +
            `  Fix: Use a mapped surface token (e.g. bg-black/25 or bg-black/30) or add a [data-theme="titanium"] override in app/src/index.css.`
        );
      }
    }
  });
}

if (smallTextCount > SMALL_TEXT_MAX) {
  failures.push(
    `[SMALL_TEXT_RATCHET] app/src: ${smallTextCount} uses of text-[10px]/text-[10.5px] exceed ratchet ${SMALL_TEXT_MAX}.\n` +
      `  Why: AGENTS.md UI rule 5 forbids small-print pile-ups; secondary text should be >= 11px.\n` +
      `  Fix: Use text-[11px]+ or move the detail into a title tooltip.`
  );
}

const rsFiles = walk(path.join(ROOT, "app/src-tauri/src"), [".rs"]);
// Deny-by-default: only the persistence layer may use blocking std::fs (new modules are covered automatically).
const BLOCKING_FS_ALLOWED = (r) =>
  r.startsWith("app/src-tauri/src/storage/") || r === "app/src-tauri/src/platform/fs_sec.rs";
const SSH_BUILDER = "app/src-tauri/src/ssh.rs";
const PROCESS_HELPER = "app/src-tauri/src/platform/process.rs";

for (const file of rsFiles) {
  const text = fs.readFileSync(file, "utf8");
  const lines = text.split("\n");
  const r = rel(file);

  if (lines.length > MAX_LINES) {
    failures.push(
      `[FILE_SIZE] ${r}: ${lines.length} lines exceeds max ${MAX_LINES}.\n` +
        `  Fix: Extract cohesive responsibilities into a dedicated module under app/src-tauri/src/.`
    );
  }

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("//")) return;

    if (!BLOCKING_FS_ALLOWED(r) && /\bstd::fs\b/.test(line)) {
      failures.push(
        `[NO_BLOCKING_FS_IN_HOT_ASYNC] ${r}:${idx + 1}: blocking 'std::fs' in hot async path (${trimmed}).\n` +
          `  Why: Synchronous disk I/O stalls Tokio worker threads during polling/watching.\n` +
          `  Fix: Use 'tokio::fs' or offload storage calls via 'tokio::task::spawn_blocking'.`
      );
    }

    if (r !== PROCESS_HELPER && /\bCommand::new\(/.test(line)) {
      failures.push(
        `[NO_RAW_COMMAND_NEW] ${r}:${idx + 1}: raw 'Command::new(' outside ${PROCESS_HELPER}.\n` +
          `  Why: Unwrapped subprocesses flash console windows on Windows (missing CREATE_NO_WINDOW).\n` +
          `  Fix: Use 'platform::process::silent_command' (or 'silent_std_command') from ${PROCESS_HELPER}.`
      );
    }

    if (
      r !== SSH_BUILDER &&
      r !== PROCESS_HELPER &&
      /(?:Command::new|silent_(?:std_)?command)\(\s*"ssh"\s*\)/.test(line)
    ) {
      failures.push(
        `[SSH_BUILDER_ONLY] ${r}:${idx + 1}: direct ssh command construction outside ${SSH_BUILDER}.\n` +
          `  Why: Node fields come from AI handoff JSON; only the central builder validates host/user and inserts '--' so values like '-oProxyCommand=...' can never become ssh options.\n` +
          `  Fix: Use 'ssh::command(node, SshMode::..., &extra_args, remote_cmd)' from ${SSH_BUILDER}.`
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
            `  Fix: Move OS-specific paths into app/src-tauri/src/platform/ or guard with #[cfg(target_os = "macos")].`
        );
      }
    }

    if (/\.emit\(\s*"cockpit:\/\/(telemetry|carrier-quality-updated)"/.test(line)) {
      failures.push(
        `[NO_GLOBAL_TELEMETRY_BROADCAST] ${r}:${idx + 1}: global telemetry emit detected (${trimmed}).\n` +
          `  Why: Broadcasting periodic telemetry wakes hidden WebViews (main/popover) and wastes CPU/battery.\n` +
          `  Fix: Call 'state::emit_to_visible_windows(app, ...)' in app/src-tauri/src/state.rs.`
      );
    }
  });
}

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
      : []
  );

  const invokedCmds = new Set([...tsText.matchAll(/invoke\("([a-z0-9_]+)"/g)].map((m) => m[1]));
  for (const cmd of invokedCmds) {
    if (!registeredCmds.has(cmd)) {
      failures.push(
        `[IPC_CONTRACT_PARITY] app/src/lib/tauri.ts invokes '${cmd}' which is missing from tauri::generate_handler![] in app/src-tauri/src/lib.rs.\n` +
          `  Fix: Register 'commands::${cmd}' in app/src-tauri/src/lib.rs or fix the command name in app/src/lib/tauri.ts.`
      );
    }
  }
  for (const cmd of registeredCmds) {
    if (!invokedCmds.has(cmd)) {
      failures.push(
        `[IPC_DEAD_COMMAND] app/src-tauri/src/lib.rs registers 'commands::${cmd}' but app/src/lib/tauri.ts never invokes it.\n` +
          `  Why: Unused IPC commands widen the WebView attack surface and drift silently.\n` +
          `  Fix: Add a typed method to 'api' in app/src/lib/tauri.ts, or remove the command from generate_handler![].`
      );
    }
  }
}

const rustSources = rsFiles.map((f) => fs.readFileSync(f, "utf8")).join("\n");
for (const file of feFiles) {
  const text = fs.readFileSync(file, "utf8");
  for (const m of text.matchAll(/subscribeEvent(?:<[^()]*>)?\(\s*"(cockpit:\/\/[a-z0-9-]+)"/g)) {
    if (!rustSources.includes(`"${m[1]}"`)) {
      failures.push(
        `[EVENT_CONTRACT_PARITY] ${rel(file)} subscribes to '${m[1]}' but no Rust source under app/src-tauri/src emits it.\n` +
          `  Fix: Emit it via app.emit / state::emit_to_visible_windows, or fix the event name.`
      );
    }
  }
}

const tauriConf = JSON.parse(fs.readFileSync(path.join(ROOT, "app/src-tauri/tauri.conf.json"), "utf8"));
const csp = tauriConf?.app?.security?.csp;
const scriptSrc = typeof csp === "string" ? csp : csp?.["script-src"] ?? csp?.["default-src"] ?? "";
if (!csp || /unsafe-inline|unsafe-eval/.test(scriptSrc)) {
  failures.push(
    `[CSP_REQUIRED] app/src-tauri/tauri.conf.json: app.security.csp must be set and script-src must not allow 'unsafe-inline'/'unsafe-eval' (got ${JSON.stringify(csp)}).\n` +
      `  Why: Without CSP any injected markup (e.g. a crafted node name) could run script with IPC access.\n` +
      `  Fix: Restore the object CSP with script-src 'self' and connect-src 'ipc: http://ipc.localhost'.`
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
            `  Why: REALITY resolves its camouflage target per connection; with rotate, one unreachable upstream stalls ~1/3 of handshakes by the resolver timeout.\n` +
            `  Fix: Probe upstreams first, keep only reachable ones in order, and use 'options timeout:1 attempts:2'.`
        );
      }
    });
}

const mihomoRulesPath = path.join(ROOT, "references/mihomo-rules.yaml");
if (fs.existsSync(mihomoRulesPath)) {
  const ruleLines = fs.readFileSync(mihomoRulesPath, "utf8").split("\n");
  ruleLines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return;
    if (/^GEOIP,/i.test(trimmed) && !/,no-resolve$/i.test(trimmed)) {
      failures.push(
        `[NO_GEOIP_WITHOUT_NO_RESOLVE] references/mihomo-rules.yaml:${idx + 1}: '${trimmed}' is missing ',no-resolve'.\n` +
          `  Why: GEOIP without 'no-resolve' forces synchronous local DoH lookups for every uncached overseas domain (+150-400ms latency), breaking Fake-IP instant dispatch.\n` +
          `  Fix: Append ',no-resolve' to the GEOIP rule.`
      );
    }
  });
}

const pkgJson = fs.readFileSync(path.join(ROOT, "app/package.json"), "utf8");
const pkgVer = JSON.parse(pkgJson).version;
const tauriVer = tauriConf.version;
const cargoToml = fs.readFileSync(path.join(ROOT, "app/src-tauri/Cargo.toml"), "utf8");
const cargoVer = cargoToml.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
if (!(pkgVer && tauriVer && cargoVer && pkgVer === tauriVer && tauriVer === cargoVer)) {
  failures.push(
    `[VERSION_PARITY] Version mismatch across manifests: package.json=${pkgVer}, Cargo.toml=${cargoVer}, tauri.conf.json=${tauriVer}.\n` +
      `  Why: Release tags & Tauri updater rely on identical version numbers across JS/Rust/Tauri configs.\n` +
      `  Fix: Align 'version' in app/package.json, app/src-tauri/Cargo.toml, and app/src-tauri/tauri.conf.json.`
  );
}

const changelogPath = path.join(ROOT, "CHANGELOG.md");
const changelog = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, "utf8") : "";
if (!new RegExp(`^## v${pkgVer.replace(/\./g, "\\.")}\\b`, "m").test(changelog)) {
  failures.push(
    `[CHANGELOG_PARITY] CHANGELOG.md has no '## v${pkgVer}' section.\n` +
      `  Why: .github/workflows/release-app.yml uses that section as the GitHub Release body.\n` +
      `  Fix: Add a '## v${pkgVer} — <date>' section at the top of CHANGELOG.md describing the release.`
  );
}

const ciPath = path.join(ROOT, ".github/workflows/ci.yml");
const ciText = fs.existsSync(ciPath) ? fs.readFileSync(ciPath, "utf8") : "";
if (!ciText.includes("windows-latest") || !ciText.includes("scripts/check.mjs")) {
  failures.push(
    `[WINDOWS_CI_PARITY] .github/workflows/ci.yml must test 'windows-latest' via 'node scripts/check.mjs'.\n` +
      `  Why: Cross-platform regressions must be blocked in CI before merge.\n` +
      `  Fix: Include 'windows-latest' in quality-gate matrix and run 'node scripts/check.mjs'.`
  );
}

const pkgTestScript = JSON.parse(pkgJson).scripts?.test ?? "";
if (!pkgTestScript.includes("src/**/*.test.ts")) {
  failures.push(
    `[TEST_DISCOVERY] app/package.json 'test' script must glob "src/**/*.test.ts" (found: ${pkgTestScript}).\n` +
      `  Why: A hand-written file list silently skips every newly added *.test.ts (paper gate).\n` +
      `  Fix: Use 'node --experimental-strip-types --test "src/**/*.test.ts"'.`
  );
}

const forbiddenSecretFiles = walk(ROOT, [".key", ".pem", "secrets.json", "nodes.json", "intel_keys.json"]);
for (const file of forbiddenSecretFiles) {
  failures.push(
    `[NO_TRACKED_SECRETS] ${rel(file)}: sensitive credential or private key file found in repository.\n` +
      `  Why: SSH keys, signing keys, and node credentials must never enter the Git workspace.\n` +
      `  Fix: Remove the file from the repository and store it under ~/.config/clearpath/ or ~/.ssh/.`
  );
}

if (failures.length > 0) {
  console.error(`lint-arch failed with ${failures.length} violation(s):\n\n${failures.join("\n\n")}`);
  process.exit(1);
}

console.log(
  `lint-arch PASS (${feFiles.length} TS/TSX files, ${rsFiles.length} Rust files, IPC/version/Windows CI parity v${pkgVer} verified, 0 violations)`
);
