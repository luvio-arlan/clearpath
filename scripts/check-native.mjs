#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IS_WIN = process.platform === "win32";
const args = new Set(process.argv.slice(2));
for (const flag of args) {
  if (!["--fast"].includes(flag)) {
    console.error("Usage: node scripts/check.mjs [--fast]");
    process.exit(flag === "--help" ? 0 : 1);
  }
}
const FAST = args.has("--fast");

function run(cmd, args) {
  const shell = IS_WIN && cmd === "pnpm";
  const result = spawnSync(shell ? "pnpm.cmd" : cmd, args, { cwd: ROOT, stdio: "inherit", shell });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (!FAST) {
  run("pnpm", ["--dir", "app", "run", "check:build"]);
  run("pnpm", ["--dir", "app", "run", "check:rust"]);
}
console.log(FAST ? "FAST CHECKS PASSED (run without --fast before committing)" : "ALL CHECKS PASSED");
