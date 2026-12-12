#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "app/dist");
const MANIFEST = path.join(DIST, ".vite/manifest.json");
const BUDGET_CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, "app/budget.json"), "utf8"));
const BUDGETS = BUDGET_CONFIG.entries;
const MAX_TOTAL_BYTES = BUDGET_CONFIG.maxTotalBytes;

if (!fs.existsSync(MANIFEST)) {
  console.error(
    "[BUDGET_CHECK] app/dist/.vite/manifest.json missing.\n  Fix: run 'pnpm --dir app build' (vite build.manifest must stay enabled)."
  );
  process.exit(1);
}
const manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
const size = (file) => fs.statSync(path.join(DIST, file)).size;
const entryKey = Object.keys(manifest).find((k) => manifest[k].isEntry);

function closure(key, seen = new Set()) {
  if (seen.has(key)) return seen;
  seen.add(key);
  for (const dep of manifest[key]?.imports ?? []) closure(dep, seen);
  return seen;
}
function bytes(keys) {
  const files = new Set();
  for (const k of keys) {
    files.add(manifest[k].file);
    for (const css of manifest[k].css ?? []) files.add(css);
  }
  return [...files].reduce((sum, f) => sum + size(f), 0);
}

const failures = [];
const report = [];
for (const [name, budget] of Object.entries(BUDGETS)) {
  const key = Object.keys(manifest).find((k) => manifest[k].name === name && !manifest[k].isEntry);
  if (!key) {
    failures.push(`[BUDGET_CHECK] ${name} is no longer a lazy chunk.\n  Fix: keep window roots lazy-loaded in app/src/main.tsx.`);
    continue;
  }
  const total = bytes(closure(entryKey, closure(key)));
  report.push(`${name} ${total}/${budget}`);
  if (total > budget) {
    failures.push(
      `[BUDGET_CHECK] ${name} cold-load closure ${total} bytes exceeds ${budget}.\n  Fix: lazy-load heavy views/libraries (React.lazy / dynamic import()).`
    );
  }
}
for (const [name, scenario] of Object.entries(BUDGET_CONFIG.scenarios)) {
  const keys = closure(entryKey);
  for (const chunk of scenario.chunks) {
    const key = Object.keys(manifest).find((k) => manifest[k].name === chunk);
    if (!key) failures.push(`[BUDGET_CHECK] missing ${name} startup chunk ${chunk}`);
    else closure(key, keys);
  }
  const size = bytes(keys);
  report.push(`${name} startup ${size}/${scenario.bytes}`);
  if (size > scenario.bytes) failures.push(`[BUDGET_CHECK] ${name} startup ${size} bytes exceeds ${scenario.bytes}.`);
}
const assets = path.join(DIST, "assets");
const total = fs
  .readdirSync(assets)
  .filter((f) => /\.(js|css)$/.test(f))
  .reduce((s, f) => s + size(path.join("assets", f)), 0);
if (total > MAX_TOTAL_BYTES) {
  failures.push(`[BUDGET_CHECK] total JS+CSS ${total} bytes exceeds ${MAX_TOTAL_BYTES}.`);
}

if (failures.length) {
  console.error(failures.join("\n\n"));
  process.exit(1);
}
console.log(`budget PASS (${report.join(", ")}, total ${total}/${MAX_TOTAL_BYTES})`);
