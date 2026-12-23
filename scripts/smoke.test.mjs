import assert from "node:assert/strict";
import test from "node:test";
import { checkRuntimeBudget, checkSum, installerBudgetKey, smokeCommand, summarizeRuns } from "./smoke.mjs";

test("smoke launches an independent app via Launch Services and keeps raw executables direct", () => {
  const args = ["--smoke", "--smoke-out", "test result.json"];
  assert.deepEqual(smokeCommand("A B.app", args[2]), ["/usr/bin/open", "-n", "-W", "A B.app", "--args", ...args]);
  assert.deepEqual(smokeCommand("binary", args[2]), ["binary", ...args]);
});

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

test("T2 negative-control: a per-target override applies only to its own target", () => {
  const perTarget = { ...budget, byTarget: { "windows-x86_64": { firstPaintMs: 7000 } } };
  const run = { ok: true, firstPaintMs: 4673, residentBytes: 46_000_000, idleCpuPercent: 0.2 };
  assert.deepEqual(checkRuntimeBudget({ ...run, os: "windows", arch: "x86_64" }, perTarget), []);
  assert.ok(checkRuntimeBudget({ ...run, os: "macos", arch: "aarch64" }, perTarget)[0]?.includes("4673 ms exceeds 4000 ms"));
  assert.ok(checkRuntimeBudget({ ...run, firstPaintMs: 7001, os: "windows", arch: "x86_64" }, perTarget)[0]?.includes("exceeds 7000 ms"));
});

test("T2 negative-control: repeated launches gate on the median and any failed launch fails", () => {
  const run = (firstPaintMs) => ({ ok: true, os: "macos", arch: "aarch64", firstPaintMs, residentBytes: 100, idleCpuPercent: 0.5 });
  const summary = summarizeRuns([run(5391), run(1200), run(1500)]);
  assert.equal(summary.firstPaintMs, 1500);
  assert.equal(summary.coldFirstPaintMs, 5391);
  assert.deepEqual(checkRuntimeBudget(summary, budget), []);
  assert.ok(checkRuntimeBudget(summarizeRuns([run(4500), run(4600), run(1000)]), budget)[0]?.includes("4500 ms exceeds"));
  assert.equal(summarizeRuns([run(1000), { ok: false, error: "crash" }]).ok, false);
  assert.equal(summarizeRuns([]).ok, false);
});

test("T2 negative-control: smoke only accepts the installer listed in SHA256SUMS", () => {
  const sums = "aaa  Clearpath_7.0.0_aarch64.dmg\nbbb  Clearpath_7.0.0_x64-setup.exe\n";
  assert.equal(checkSum(sums, "Clearpath_7.0.0_aarch64.dmg", "aaa"), null);
  assert.ok(checkSum(sums, "Clearpath_7.0.0_aarch64.dmg", "zzz")?.includes("differs"));
  assert.ok(checkSum(sums, "Clearpath_7.0.0_x64.dmg", "aaa")?.includes("not listed"));
  assert.equal(installerBudgetKey("darwin-aarch64", "a/Clearpath_7.0.0_aarch64.dmg"), "darwin-aarch64.dmg");
  assert.equal(installerBudgetKey("windows-x86_64", "Clearpath_7.0.0_x64-setup.exe"), "windows-x86_64-setup.exe");
});
