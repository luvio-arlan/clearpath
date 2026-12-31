import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkRuntime, checkSum, smokeCommand, summarizeRuns } from "./smoke.mjs";

test("smoke opens an independent app via Launch Services and keeps executables direct", () => {
  const args = ["--smoke", "--smoke-out", "test result.json"];
  assert.deepEqual(smokeCommand("A B.app", args[2]), ["/usr/bin/open", "-n", "-W", "A B.app", "--args", ...args]);
  assert.deepEqual(smokeCommand("binary", args[2]), ["binary", ...args]);
});

const run = { ok: true, version: "1.2.3", os: "macos", arch: "aarch64", firstPaintMs: 1200, residentBytes: 90_000_000, idleCpuPercent: 0.2 };

test("Apple Silicon launch checks retain all three runtime limits", () => {
  assert.deepEqual(checkRuntime({ ...run, firstPaintMs: 5000, residentBytes: 200_000_000, idleCpuPercent: 3 }), []);
  const slow = checkRuntime({ ...run, firstPaintMs: 5001, residentBytes: 200_000_001, idleCpuPercent: 3.01 });
  assert.equal(slow.length, 3);
  assert.match(slow[0], /5001 ms exceeds 5000 ms/);
  assert.match(checkRuntime({ ok: false, error: "white screen" })[0], /white screen/);
});

test("one invalid, failed or unrelated launch cannot hide behind the other two", () => {
  for (const sample of [
    null,
    undefined,
    { ok: false },
    { ...run, ok: "true" },
    { ...run, firstPaintMs: 0 },
    { ...run, residentBytes: 0 },
    { ...run, idleCpuPercent: -1 },
    { ...run, residentBytes: NaN },
    { ...run, idleCpuPercent: Infinity },
    { ...run, firstPaintMs: undefined },
    { ...run, version: "1.2.4" },
    { ...run, arch: "x86_64" },
  ]) {
    assert.equal(summarizeRuns([run, sample, run]).ok, false, JSON.stringify(sample));
  }
  assert.equal(summarizeRuns([]).ok, false);
});

test("repeated launches use medians and keep the first cold start", () => {
  const summary = summarizeRuns([{ ...run, firstPaintMs: 5391 }, run, { ...run, firstPaintMs: 1500, idleCpuPercent: 0 }]);
  assert.equal(summary.firstPaintMs, 1500);
  assert.equal(summary.coldFirstPaintMs, 5391);
  assert.deepEqual(checkRuntime(summary), []);
  assert.equal(summarizeRuns([run, { ...run, firstPaintMs: 2400 }]).firstPaintMs, 1800);
  assert.match(checkRuntime(summarizeRuns([run, { ...run, firstPaintMs: 5500 }, { ...run, firstPaintMs: 5600 }]))[0], /5500 ms exceeds/);
});

test("the smoke test accepts exactly one matching installer digest", () => {
  const file = "Clearpath_7.0.0_aarch64.dmg";
  const digest = "a".repeat(64);
  const sums = `${digest}  ${file}\n`;
  assert.equal(checkSum(sums, file, digest), null);
  assert.match(checkSum(sums, file, "b".repeat(64)), /differs/);
  assert.match(checkSum(sums, "other.dmg", digest), /not listed/);
  assert.match(checkSum(sums + sums, file, digest), /duplicate/);
});

test("the CLI never reuses an earlier measurement or accepts a crash after writing a report", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "test-smoke-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const exe = path.join(tmp, "runner");
  const out = path.join(tmp, "summary.json");
  const cli = fileURLToPath(new URL("./smoke.mjs", import.meta.url));
  const launch = (count, body) => {
    fs.writeFileSync(exe, `#!/bin/sh\n${body}\n`, { mode: 0o700 });
    return spawnSync(process.execPath, [cli, exe, "--out", out, "--runs", count], { env: { ...process.env, TMPDIR: tmp }, encoding: "utf8" });
  };
  const write = `echo '${JSON.stringify(run)}' > "$3"`;
  assert.equal(launch("2", write).status, 0);
  assert.equal(JSON.parse(fs.readFileSync(out, "utf8")).runs, 2);
  assert.equal(launch("2.5", write).status, 2);
  assert.equal(launch("1", "exit 0").status, 1);
  assert.equal(JSON.parse(fs.readFileSync(out, "utf8")).ok, false);
  assert.equal(launch("1", `${write}\nexit 3`).status, 1);
  assert.deepEqual(fs.readdirSync(tmp).sort(), ["runner", "summary.json"]);
});
