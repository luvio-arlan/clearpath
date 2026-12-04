#!/usr/bin/env node
// Runs AFTER `vite build` (scripts/check.mjs step order): a missing dist is a failure, never a skip.
// Budgets are per window entry (static import closure from the Vite manifest), plus a total cap.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../app/dist");
const MANIFEST = path.join(DIST, ".vite/manifest.json");
// Ratchet: only ever lower these.
// Keyed by chunk name; sizes include the shared entry chunk + CSS (v1.0 baseline: 364 KB / 442 KB, was 552 KB for both).
const BUDGETS = {
  PopoverHud: 380_000, // tray popover cold open
  CockpitApp: 460_000, // main window first paint (secondary tabs are lazy)
};
const MAX_TOTAL_BYTES = 1_000_000;

if (!fs.existsSync(MANIFEST)) {
  console.error("[BUDGET_CHECK] app/dist/.vite/manifest.json missing.\n  Fix: run 'pnpm --dir app build' (vite build.manifest must stay enabled).");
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
    failures.push(`[BUDGET_CHECK] ${name} cold-load closure ${total} bytes exceeds ${budget}.\n  Fix: lazy-load heavy views/libraries (React.lazy / dynamic import()).`);
  }
}
const assets = path.join(DIST, "assets");
const total = fs.readdirSync(assets).filter((f) => /\.(js|css)$/.test(f)).reduce((s, f) => s + size(path.join("assets", f)), 0);
if (total > MAX_TOTAL_BYTES) failures.push(`[BUDGET_CHECK] total JS+CSS ${total} bytes exceeds ${MAX_TOTAL_BYTES}.`);

if (failures.length) {
  console.error(failures.join("\n\n"));
  process.exit(1);
}
console.log(`budget PASS (${report.join(", ")}, total ${total}/${MAX_TOTAL_BYTES})`);
