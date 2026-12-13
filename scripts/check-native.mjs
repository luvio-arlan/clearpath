#!/usr/bin/env node
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IS_WIN = process.platform === "win32";
const args = new Set(process.argv.slice(2));
for (const flag of args) {
  if (!["--fast", "--no-xwin", "--xwin"].includes(flag)) {
    console.error("Usage: node scripts/check.mjs [--fast] [--no-xwin | --xwin]");
    process.exit(flag === "--help" ? 0 : 1);
  }
}
const FAST = args.has("--fast");
const explicitXwin = args.has("--xwin") || (process.env.CLEARPATH_XWIN ?? process.env.NISP_XWIN) === "1";
const skipXwin = FAST || args.has("--no-xwin") || process.env.CLEARPATH_XWIN === "0";

function buildEnv() {
  if (process.platform !== "darwin") return process.env;
  const extraPaths = ["/opt/homebrew/opt/llvm/bin", "/opt/homebrew/opt/lld/bin", "/usr/local/opt/llvm/bin", "/usr/local/opt/lld/bin"].filter((p) =>
    fs.existsSync(p),
  );
  if (extraPaths.length === 0) return process.env;
  return { ...process.env, PATH: `${extraPaths.join(":")}:${process.env.PATH ?? ""}` };
}

const env = buildEnv();
function run(cmd, args) {
  const shell = IS_WIN && cmd === "pnpm";
  const result = spawnSync(shell ? "pnpm.cmd" : cmd, args, { cwd: ROOT, env, stdio: "inherit", shell });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (!FAST) {
  run("pnpm", ["--dir", "app", "run", "check:build"]);
  run("pnpm", ["--dir", "app", "run", "check:rust"]);
  const auto = process.platform === "darwin" && !process.env.CI && spawnSync("cargo", ["xwin", "--version"], { stdio: "ignore" }).status === 0;
  if (!skipXwin && (explicitXwin || auto)) {
    run("cargo", [
      "xwin",
      "clippy",
      "--locked",
      "--manifest-path",
      "app/src-tauri/Cargo.toml",
      "--workspace",
      "--target",
      "x86_64-pc-windows-msvc",
      "--all-targets",
      "--",
      "-D",
      "warnings",
    ]);
  }
}
console.log(FAST ? "FAST CHECKS PASSED (run without --fast before committing)" : "ALL CHECKS PASSED");
