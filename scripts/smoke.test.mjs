import assert from "node:assert/strict";
import test from "node:test";
import { checkRuntimeBudget, checkSum, installerBudgetKey } from "./smoke.mjs";

const budget = { firstPaintMs: 4000, residentBytes: 150_000_000, idleCpuPercent: 1 };

test("T2 negative-control: runtime budget rejects regressions, missing readings and failed runs", () => {
  assert.deepEqual(checkRuntimeBudget({ ok: true, firstPaintMs: 1200, residentBytes: 90_000_000, idleCpuPercent: 0.2 }, budget), []);

  const slow = checkRuntimeBudget({ ok: true, firstPaintMs: 4500, residentBytes: 160_000_000, idleCpuPercent: 3 }, budget);
  assert.equal(slow.length, 3);
  assert.ok(slow[0].includes("4500 ms exceeds 4000 ms"));

  assert.ok(checkRuntimeBudget({ ok: true, firstPaintMs: 1200, idleCpuPercent: 0.2 }, budget).some((p) => p.includes("no reading")));
  assert.ok(checkRuntimeBudget({ ok: false, error: "white screen" }, budget)[0].includes("white screen"));
  assert.ok(checkRuntimeBudget({ ok: true, firstPaintMs: 1, residentBytes: 1, idleCpuPercent: 0 }, {}).some((p) => p.includes("not set")));
});

test("T2 negative-control: smoke only accepts the installer listed in SHA256SUMS", () => {
  const sums = "aaa  Clearpath_7.0.0_aarch64.dmg\nbbb  Clearpath_7.0.0_x64-setup.exe\n";
  assert.equal(checkSum(sums, "Clearpath_7.0.0_aarch64.dmg", "aaa"), null);
  assert.ok(checkSum(sums, "Clearpath_7.0.0_aarch64.dmg", "zzz")?.includes("differs"));
  assert.ok(checkSum(sums, "Clearpath_7.0.0_x64.dmg", "aaa")?.includes("not listed"));
  assert.equal(installerBudgetKey("darwin-x64", "a/Clearpath_7.0.0_x64.dmg"), "darwin-x64.dmg");
  assert.equal(installerBudgetKey("windows-x86_64", "Clearpath_7.0.0_x64-setup.exe"), "windows-x86_64-setup.exe");
});
