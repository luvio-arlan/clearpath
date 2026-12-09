#!/usr/bin/env node
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IS_WIN = process.platform === "win32";
const args = new Set(process.argv.slice(2));
// --fast: lint + typecheck + unit tests only (seconds; for AI/edit loops). Run the full gate before committing.
// --xwin / --no-xwin: force or skip the macOS-hosted Windows cross-clippy step (auto when cargo-xwin exists).
const FAST = args.has("--fast");
const explicitXwin = args.has("--xwin") || (process.env.CLEARPATH_XWIN ?? process.env.NISP_XWIN) === "1";
const skipXwin = FAST || args.has("--no-xwin") || process.env.CLEARPATH_XWIN === "0";

function buildEnv() {
  if (process.platform !== "darwin") return process.env;
  const extraPaths = [
    "/opt/homebrew/opt/llvm/bin",
    "/opt/homebrew/opt/lld/bin",
    "/usr/local/opt/llvm/bin",
    "/usr/local/opt/lld/bin",
  ].filter((p) => fs.existsSync(p));
  if (extraPaths.length === 0) return process.env;
  return { ...process.env, PATH: `${extraPaths.join(":")}:${process.env.PATH ?? ""}` };
}

const STEP_ENV = buildEnv();

function runStep(index, total, label, cmd, cmdArgs) {
  console.log(`==> [${index}/${total}] ${label}`);
  const started = Date.now();
  const bin = IS_WIN && cmd === "pnpm" ? "pnpm.cmd" : cmd;
  const res = spawnSync(bin, cmdArgs, {
    cwd: ROOT,
    env: STEP_ENV,
    stdio: "inherit",
    shell: IS_WIN && bin.endsWith(".cmd"),
  });
  if (res.error) {
    console.error(`Failed to spawn '${bin}': ${res.error.message}`);
    process.exit(1);
  }
  if (res.status !== 0) {
    console.error(`FAILED at [${index}/${total}] ${label}`);
    process.exit(res.status ?? 1);
  }
  console.log(`    ok ${label} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
}

function hasCargoXwin() {
  const probe = spawnSync("cargo", ["xwin", "--version"], {
    cwd: ROOT,
    stdio: "ignore",
  });
  return probe.status === 0;
}

const runXwin =
  !skipXwin && (explicitXwin || (process.platform === "darwin" && !process.env.CI && hasCargoXwin()));

const fastSteps = [
  ["Architecture & static guardrails (lint-arch)", process.execPath, ["scripts/lint-arch.mjs"]],
  ["Frontend TypeScript typecheck", "pnpm", ["--dir", "app", "exec", "tsc", "--noEmit"]],
  ["Frontend unit tests", "pnpm", ["--dir", "app", "test"]],
  ["Release manifest & engine script tests", process.execPath, ["--test", "scripts/release-manifest.test.mjs", "scripts/lint-engine.test.mjs", "scripts/prepare-engine.test.mjs"]],
];

const steps = FAST ? fastSteps : [
  ...fastSteps,
  ["Frontend production build", "pnpm", ["--dir", "app", "build"]],
  ["Frontend bundle budget", process.execPath, ["scripts/check-budget.mjs"]],
  [
    "Rust clippy (zero warnings)",
    "cargo",
    ["clippy", "--manifest-path", "app/src-tauri/Cargo.toml", "--all-targets", "--", "-D", "warnings"],
  ],
  ["Rust unit tests", "cargo", ["test", "--manifest-path", "app/src-tauri/Cargo.toml"]],
];

if (runXwin) {
  steps.push([
    "Windows cross-clippy (cargo-xwin x86_64-pc-windows-msvc)",
    "cargo",
    [
      "xwin",
      "clippy",
      "--manifest-path",
      "app/src-tauri/Cargo.toml",
      "--target",
      "x86_64-pc-windows-msvc",
      "--all-targets",
      "--",
      "-D",
      "warnings",
    ],
  ]);
}

steps.forEach(([label, cmd, cmdArgs], idx) => {
  runStep(idx + 1, steps.length, label, cmd, cmdArgs);
});

console.log(FAST ? "FAST CHECKS PASSED (run without --fast before committing)" : "ALL CHECKS PASSED");
