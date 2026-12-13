#!/usr/bin/env node
// 安装包冒烟：启动真实构建产物的 --smoke 模式，读取冷启动首帧、空闲 CPU 与常驻内存，按 app/budget.json 的 runtime 段卡预算。
//   node scripts/smoke.mjs <Clearpath.app | *.dmg | *-setup.exe | 可执行文件> [--out result.json] [--no-budget]
// .dmg 会只读挂载后运行；NSIS 安装包会静默装到临时目录后运行（CI 一次性机器）。数据目录由 --smoke 自动隔离，不碰用户配置。
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUN_TIMEOUT_MS = 150_000;
const SIDE_EXE = /^(uninstall|mihomo|clearpath-helper)/i;

/** 预算检查：返回超标说明列表。缺失的读数算失败，不当作通过。 */
export function checkRuntimeBudget(result, budget) {
  if (!result?.ok) return [`smoke run failed: ${result?.error ?? "no result"}`];
  const rows = [
    ["firstPaintMs", "cold start to first paint", "ms"],
    ["residentBytes", "idle resident memory", "bytes"],
    ["idleCpuPercent", "idle CPU", "%"],
  ];
  const problems = [];
  for (const [key, label, unit] of rows) {
    const limit = budget?.[key];
    const value = result[key];
    if (typeof limit !== "number") problems.push(`budget.runtime.${key} is not set`);
    else if (typeof value !== "number") problems.push(`${label}: no reading`);
    else if (value > limit) problems.push(`${label}: ${value} ${unit} exceeds ${limit} ${unit}`);
  }
  return problems;
}

function mainExeInDir(dir) {
  const exes = fs
    .readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith(".exe") && !SIDE_EXE.test(f))
    .map((f) => path.join(dir, f));
  if (exes.length !== 1) throw new Error(`expected one app executable in ${dir}, found: ${exes.map((e) => path.basename(e)).join(", ") || "none"}`);
  return exes[0];
}

function appBinary(appPath) {
  const plist = path.join(appPath, "Contents", "Info.plist");
  const name = execFileSync("plutil", ["-extract", "CFBundleExecutable", "raw", "-o", "-", plist], { encoding: "utf8" }).trim();
  return path.join(appPath, "Contents", "MacOS", name);
}

/** 把输入解析成可执行文件；返回 { exe, cleanup }。 */
function resolveTarget(input) {
  const abs = path.resolve(input);
  if (abs.endsWith(".app")) return { exe: appBinary(abs), cleanup: () => {} };
  if (abs.endsWith(".dmg")) {
    const mount = fs.mkdtempSync(path.join(os.tmpdir(), "clearpath-dmg-"));
    execFileSync("hdiutil", ["attach", abs, "-nobrowse", "-readonly", "-mountpoint", mount], { stdio: "inherit" });
    const app = fs.readdirSync(mount).find((f) => f.endsWith(".app"));
    if (!app) throw new Error(`no .app inside ${input}`);
    return { exe: appBinary(path.join(mount, app)), cleanup: () => execFileSync("hdiutil", ["detach", mount, "-force"], { stdio: "inherit" }) };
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
    const child = spawn(exe, ["--smoke", "--smoke-out", out], { stdio: "ignore" });
    const timer = setTimeout(() => child.kill("SIGKILL"), RUN_TIMEOUT_MS);
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (!fs.existsSync(out)) return resolve({ ok: false, error: `exited with ${code ?? "signal"} and wrote no result` });
      resolve(JSON.parse(fs.readFileSync(out, "utf8")));
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, error: err.message });
    });
  });
}

async function main(argv) {
  const target = argv.find((a) => !a.startsWith("--") && argv[argv.indexOf(a) - 1] !== "--out");
  if (!target) {
    console.error("Usage: node scripts/smoke.mjs <app|dmg|setup.exe|binary> [--out result.json] [--no-budget]");
    return 2;
  }
  const outIdx = argv.indexOf("--out");
  const out = path.resolve(outIdx >= 0 ? argv[outIdx + 1] : path.join(os.tmpdir(), `clearpath-smoke-${process.pid}.json`));
  const { exe, cleanup } = resolveTarget(target);
  let result;
  try {
    result = await runSmoke(exe, out);
  } finally {
    cleanup();
  }
  console.log(JSON.stringify(result));
  if (argv.includes("--no-budget")) return result.ok ? 0 : 1;
  const budget = JSON.parse(fs.readFileSync(path.join(ROOT, "app/budget.json"), "utf8")).runtime;
  const problems = checkRuntimeBudget(result, budget);
  for (const p of problems)
    console.error(
      `[RUNTIME_BUDGET] ${p}.\n  Fix: Find the regression (startup work, idle timers, retained data) or raise app/budget.json runtime with a reason in the commit.`,
    );
  if (problems.length === 0) {
    console.log(
      `smoke PASS (first paint ${result.firstPaintMs} ms, ${(result.residentBytes / 1048576).toFixed(1)} MiB resident, ${result.idleCpuPercent}% idle CPU)`,
    );
  }
  return problems.length === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
