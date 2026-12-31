#!/usr/bin/env node
// 校验同一 DMG，独立启动应用，记录首次启动及多次启动的中位数。应用的 --smoke 模式隔离用户数据。
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const RUN_TIMEOUT_MS = 150_000;
const metrics = [
  ["firstPaintMs", "first paint", "ms", 5000],
  ["residentBytes", "idle resident memory", "bytes", 200_000_000],
  ["idleCpuPercent", "idle CPU", "%", 3],
];

function invalidReading(result) {
  if (result?.ok !== true) return `smoke run failed: ${result?.error ?? "no result"}`;
  if (result.os !== "macos" || result.arch !== "aarch64" || !result.version) return "unexpected build or missing version";
  for (const [key, label] of metrics) {
    const value = result[key];
    if (!Number.isFinite(value) || value < 0 || (value === 0 && key !== "idleCpuPercent")) return `${label}: invalid reading`;
  }
  return null;
}

export function checkRuntime(result) {
  const invalid = invalidReading(result);
  if (invalid) return [invalid];
  return metrics.flatMap(([key, label, unit, limit]) => (result[key] > limit ? [`${label}: ${result[key]} ${unit} exceeds ${limit} ${unit}`] : []));
}

function median(xs) {
  xs.sort((a, b) => a - b);
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

export function summarizeRuns(results) {
  if (!results.length) return { ok: false, error: "no runs" };
  const first = results[0];
  for (const sample of results) {
    const error = invalidReading(sample);
    if (error) return { ok: false, error };
    if (sample.version !== first.version) return { ok: false, error: "version changed between launches" };
  }
  const summary = { ...first, coldFirstPaintMs: first.firstPaintMs, runs: results.length };
  for (const [key] of metrics) summary[key] = median(results.map((result) => result[key]));
  return summary;
}

export function checkSum(sumsText, fileName, sha256) {
  const lines = sumsText.split(/\r?\n/).filter((line) => line.endsWith(`  ${fileName}`));
  if (!lines.length) return `${fileName} is not listed in SHA256SUMS`;
  if (lines.length !== 1) return `duplicate entries for ${fileName}`;
  return lines[0] === `${sha256}  ${fileName}` ? null : `${fileName} checksum differs from SHA256SUMS`;
}

export function smokeCommand(exe, out) {
  const args = ["--smoke", "--smoke-out", out];
  return exe.endsWith(".app") ? ["/usr/bin/open", "-n", "-W", exe, "--args", ...args] : [exe, ...args];
}

async function withTarget(target, measure) {
  if (!target.endsWith(".dmg")) return measure(target);
  const mount = fs.mkdtempSync(path.join(os.tmpdir(), "clearpath-dmg-"));
  let mounted = false;
  try {
    execFileSync("hdiutil", ["attach", target, "-nobrowse", "-readonly", "-mountpoint", mount], { stdio: "inherit" });
    mounted = true;
    const app = path.join(mount, "Clearpath.app");
    execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });
    return await measure(app);
  } finally {
    if (mounted) execFileSync("hdiutil", ["detach", mount, "-force"], { stdio: "inherit" });
    // hdiutil 可以自行移除挂载点。这里只删除空目录。
    if (fs.existsSync(mount)) fs.rmdirSync(mount);
  }
}

function runSmoke(exe, out) {
  return new Promise((resolve) => {
    const [command, ...args] = smokeCommand(exe, out);
    const child = spawn(command, args, { stdio: "ignore", timeout: RUN_TIMEOUT_MS, killSignal: "SIGKILL" });
    child.once("error", (error) => resolve({ ok: false, error: error.message }));
    child.once("exit", (code, signal) => {
      if (code !== 0) return resolve({ ok: false, error: `exited with ${signal ?? code}` });
      if (!fs.existsSync(out)) return resolve({ ok: false, error: "wrote no result" });
      try {
        resolve(JSON.parse(fs.readFileSync(out, "utf8")));
      } catch {
        resolve({ ok: false, error: "invalid smoke result" });
      }
    });
  });
}

async function measureRuns(exe, runs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clearpath-runs-"));
  try {
    const results = [];
    for (let i = 1; i <= runs; i++) {
      const sample = await runSmoke(exe, path.join(dir, `${i}.json`));
      console.log(`run ${i}/${runs}: ${JSON.stringify(sample)}`);
      results.push(sample);
      if (invalidReading(sample)) break;
    }
    return summarizeRuns(results);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: "string" },
      runs: { type: "string", default: "1" },
      "verify-sums": { type: "string" },
    },
  });
  const runs = Number(values.runs);
  if (positionals.length !== 1 || !/^[1-9]\d*$/.test(values.runs) || !Number.isSafeInteger(runs)) {
    console.error("Usage: node scripts/smoke.mjs <app|dmg|binary> [--runs N] [--out result.json] [--verify-sums SHA256SUMS.txt]");
    return 2;
  }
  const target = path.resolve(positionals[0]);
  if (values["verify-sums"]) {
    const data = fs.readFileSync(target);
    const sha = createHash("sha256").update(data).digest("hex");
    const problem = checkSum(fs.readFileSync(values["verify-sums"], "utf8"), path.basename(target), sha);
    if (!data.length || problem) {
      console.error(`[SMOKE_CHECKSUM] ${problem ?? "empty installer"}.`);
      return 1;
    }
    console.log(`checksum PASS (${path.basename(target)}, ${data.length} bytes)`);
  }
  const result = await withTarget(target, (exe) => measureRuns(exe, runs));
  if (values.out) fs.writeFileSync(values.out, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result));
  const problems = checkRuntime(result);
  for (const problem of problems) console.error(`[SMOKE] ${problem}.`);
  if (problems.length) return 1;
  console.log(
    `smoke PASS (median of ${result.runs}: first paint ${result.firstPaintMs} ms, cold ${result.coldFirstPaintMs} ms, ${(result.residentBytes / 1048576).toFixed(1)} MiB resident, ${result.idleCpuPercent}% idle CPU)`,
  );
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
