#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
if (args.some((arg) => !["--fast", "--no-xwin", "--xwin"].includes(arg))) {
  console.error("Usage: node scripts/check.mjs [--fast] [--no-xwin | --xwin]");
  process.exit(args.includes("--help") ? 0 : 1);
}
const win = process.platform === "win32";
const result = spawnSync(win ? "pnpm.cmd" : "pnpm", ["run", "check", ...args], {
  cwd: fileURLToPath(new URL("../app/", import.meta.url)),
  shell: win,
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
