#!/usr/bin/env node
// pnpm install 时把 git 钩子指向 scripts/hooks（commit-msg + pre-commit）。不在 git 工作区（如源码包）时跳过。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
if (!fs.existsSync(path.join(root, ".git"))) {
  console.log("install-hooks: not a git checkout, skipped");
} else {
  const res = spawnSync("git", ["-C", root, "config", "core.hooksPath", "scripts/hooks"], { stdio: "inherit" });
  if (res.status !== 0) {
    console.error("install-hooks: git config core.hooksPath failed");
    process.exitCode = res.status ?? 1;
  }
}
