#!/usr/bin/env node
// 安装包冒烟：启动真实构建产物的 --smoke 模式，读取冷启动首帧、空闲 CPU 与常驻内存，按 app/budget.json 的 runtime 段卡预算。
//   node scripts/smoke.mjs <Clearpath.app | *.dmg | *-setup.exe | 可执行文件> [--out result.json] [--no-budget] [--verify-sums SHA256SUMS.txt]
//   node scripts/smoke.mjs --size-only darwin-aarch64 <安装包>   只查 budget.installers 体积
// .dmg 会只读挂载后运行；NSIS 安装包会静默装到临时目录后运行（CI 一次性机器）。数据目录由 --smoke 自动隔离，不碰用户配置。
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUN_TIMEOUT_MS = 150_000;
const SIDE_EXE = /^(uninstall|mihomo|clearpath-helper)/i;

/** 预算检查：返回超标说明列表。缺失的读数算失败，不当作通过。 */
/**
 * `budget.byTarget["<os>-<arch>"]` overrides the base limits for one target. Cold start differs by
 * platform for reasons outside the app (Rosetta translation, WebView2 start-up), so one number cannot fit all.
 */
export function checkRuntimeBudget(result, budget) {
  if (!result?.ok) return [`smoke run failed: ${result?.error ?? "no result"}`];
  const limits = { ...budget, ...budget?.byTarget?.[`${result.os}-${result.arch}`] };
  const rows = [
    ["firstPaintMs", "cold start to first paint", "ms"],
    ["residentBytes", "idle resident memory", "bytes"],
    ["idleCpuPercent", "idle CPU", "%"],
  ];
  const problems = [];
  for (const [key, label, unit] of rows) {
    const limit = limits[key];
    const value = result[key];
    if (typeof limit !== "number") problems.push(`budget.runtime.${key} is not set`);
    else if (typeof value !== "number") problems.push(`${label}: no reading`);
    else if (value > limit) problems.push(`${label}: ${value} ${unit} exceeds ${limit} ${unit}`);
  }
  return problems;
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/**
 * Several launches of the same install, summarised for the budget check. Any failed launch fails the
 * whole run; otherwise each metric is the median, which absorbs shared-VM noise and the OS's one-time
 * first-launch work (binary assessment, Rosetta translation). The first launch is kept as coldFirstPaintMs.
 */
export function summarizeRuns(results) {
  const failed = results.find((r) => !r?.ok);
  if (failed || results.length === 0) return failed ?? { ok: false, error: "no runs" };
  const pick = (key) => (results.every((r) => typeof r[key] === "number") ? median(results.map((r) => r[key])) : undefined);
  return {
    ...results[0],
    firstPaintMs: pick("firstPaintMs"),
    residentBytes: pick("residentBytes"),
    idleCpuPercent: pick("idleCpuPercent"),
    coldFirstPaintMs: results[0].firstPaintMs,
    runs: results.length,
  };
}

/** 安装包体积预算的键：<矩阵名>.dmg 或 <矩阵名>-setup.exe。 */
export function installerBudgetKey(name, file) {
  return `${name}${/\.dmg$/i.test(file) ? ".dmg" : "-setup.exe"}`;
}

/** SHA256SUMS 里找不到或对不上都算失败：冒烟的必须是草稿里那一份。 */
export function checkSum(sumsText, fileName, sha256) {
  const line = sumsText.split("\n").find((l) => l.trim().endsWith(`  ${fileName}`));
  if (!line) return `${fileName} is not listed in SHA256SUMS`;
  return line.split(/\s+/)[0] === sha256 ? null : `${fileName} checksum differs from SHA256SUMS`;
}

function mainExeInDir(dir) {
  const exes = fs
    .readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith(".exe") && !SIDE_EXE.test(f))
    .map((f) => path.join(dir, f));
  if (exes.length !== 1) throw new Error(`expected one app executable in ${dir}, found: ${exes.map((e) => path.basename(e)).join(", ") || "none"}`);
  return exes[0];
}

export function smokeCommand(exe, out) {
  const args = ["--smoke", "--smoke-out", out];
  return exe.endsWith(".app") ? ["/usr/bin/open", "-n", "-W", exe, "--args", ...args] : [exe, ...args];
}

/** 把输入解析成可执行文件；返回 { exe, cleanup }。 */
function resolveTarget(input) {
  const abs = path.resolve(input);
  if (abs.endsWith(".app")) return { exe: abs, cleanup: () => {} };
  if (abs.endsWith(".dmg")) {
    const mount = fs.mkdtempSync(path.join(os.tmpdir(), "clearpath-dmg-"));
    execFileSync("hdiutil", ["attach", abs, "-nobrowse", "-readonly", "-mountpoint", mount], { stdio: "inherit" });
    const cleanup = () => execFileSync("hdiutil", ["detach", mount, "-force"], { stdio: "inherit" });
    try {
      const app = path.join(mount, "Clearpath.app");
      execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });
      return { exe: app, cleanup };
    } catch (error) {
      cleanup();
      throw error;
    }
  }
  if (/-setup\.exe$/i.test(abs)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clearpath-install-"));
    execFileSync(abs, ["/S", `/D=${dir}`], { stdio: "inherit" });
    return { exe: mainExeInDir(dir), cleanup: () => {} };
  }
  return { exe: abs, cleanup: () => {} };
}

function runSmoke(exe, out) {
  return new Promise((resolve) => {
    fs.rmSync(out, { force: true });
    const [command, ...args] = smokeCommand(exe, out);
    const child = spawn(command, args, { stdio: "ignore" });
    const timer = setTimeout(() => child.kill("SIGKILL"), RUN_TIMEOUT_MS);
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (!fs.existsSync(out)) return resolve({ ok: false, error: `exited with ${code ?? "signal"} and wrote no result` });
      try {
        resolve(JSON.parse(fs.readFileSync(out, "utf8")));
      } catch {
        resolve({ ok: false, error: "invalid smoke result" });
      }
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, error: err.message });
    });
  });
}

function readBudget() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, "app/budget.json"), "utf8"));
}

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: "string" },
      runs: { type: "string", default: "1" },
      "no-budget": { type: "boolean" },
      "size-only": { type: "string" },
      "verify-sums": { type: "string" },
    },
  });
  const target = positionals[0];
  if (!target) {
    console.error("Usage: node scripts/smoke.mjs <app|dmg|setup.exe|binary> [--runs N] [--out result.json] [--no-budget] [--verify-sums SHA256SUMS.txt]");
    return 2;
  }
  if (values["size-only"]) {
    const key = installerBudgetKey(values["size-only"], target);
    const limit = readBudget().installers?.[key];
    const size = fs.statSync(target).size;
    if (typeof limit !== "number" || size > limit) {
      console.error(
        `[INSTALLER_BUDGET] ${key}: ${size} bytes, budget ${limit ?? "unset"}.\n  Fix: Find what grew (sidecars, geodata, assets) or raise app/budget.json installers with a reason.`,
      );
      return 1;
    }
    console.log(`installer size PASS (${key}: ${(size / 1048576).toFixed(1)} MiB of ${(limit / 1048576).toFixed(1)} MiB)`);
    return 0;
  }
  if (values["verify-sums"]) {
    const sha = createHash("sha256").update(fs.readFileSync(target)).digest("hex");
    const problem = checkSum(fs.readFileSync(values["verify-sums"], "utf8"), path.basename(target), sha);
    if (problem) {
      console.error(`[SMOKE_CHECKSUM] ${problem}.`);
      return 1;
    }
    console.log(`checksum PASS (${path.basename(target)})`);
  }
  const out = path.resolve(values.out ?? path.join(os.tmpdir(), `clearpath-smoke-${process.pid}.json`));
  const { exe, cleanup } = resolveTarget(target);
  const runs = Number.parseInt(values.runs, 10);
  if (!(runs >= 1)) throw new Error(`--runs must be a positive integer, got ${values.runs}`);
  const results = [];
  try {
    for (let i = 0; i < runs; i++) {
      const r = await runSmoke(exe, out);
      console.log(`run ${i + 1}/${runs}: ${JSON.stringify(r)}`);
      results.push(r);
      if (!r.ok) break;
    }
  } finally {
    cleanup();
  }
  const result = summarizeRuns(results);
  fs.writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result));
  if (values["no-budget"]) return result.ok ? 0 : 1;
  const problems = checkRuntimeBudget(result, readBudget().runtime);
  for (const p of problems) {
    console.error(
      `[RUNTIME_BUDGET] ${p}.\n  Fix: Find the regression (startup work, idle timers, retained data) or raise app/budget.json runtime with a reason in the commit.`,
    );
  }
  if (problems.length === 0) {
    console.log(
      `smoke PASS (median of ${result.runs}: first paint ${result.firstPaintMs} ms, cold ${result.coldFirstPaintMs} ms, ${(result.residentBytes / 1048576).toFixed(1)} MiB resident, ${result.idleCpuPercent}% idle CPU)`,
    );
  }
  return problems.length === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
