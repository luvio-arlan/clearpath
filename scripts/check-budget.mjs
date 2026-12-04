#!/usr/bin/env node
// Runs AFTER `vite build` (scripts/check.mjs step order): a missing dist is a failure, never a skip.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ASSETS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../app/dist/assets");
const MAX_TOTAL_BYTES = 1_500_000;

if (!fs.existsSync(ASSETS)) {
  console.error("[BUDGET_CHECK] app/dist/assets missing.\n  Fix: run 'pnpm --dir app build' before this check.");
  process.exit(1);
}
const files = fs.readdirSync(ASSETS).filter((f) => /\.(js|css)$/.test(f));
const total = files.reduce((sum, f) => sum + fs.statSync(path.join(ASSETS, f)).size, 0);
if (total > MAX_TOTAL_BYTES) {
  console.error(
    `[BUDGET_CHECK] app/dist/assets JS+CSS ${total} bytes exceeds ${MAX_TOTAL_BYTES}.\n` +
      "  Fix: Keep heavy/optional views lazy-loaded and avoid bloated frontend dependencies."
  );
  process.exit(1);
}
console.log(`budget PASS (${files.length} assets, ${total} bytes ≤ ${MAX_TOTAL_BYTES})`);
