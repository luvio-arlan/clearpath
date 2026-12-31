#!/usr/bin/env node
// 一键发版：工作区干净 → 改版本号（package.json 为唯一来源，同步 tauri.conf / Cargo）→ 按提交生成 CHANGELOG 段 → 完整门禁 → 提交推 main → 触发流水线。
// 流水线：构建 → Apple Silicon 安装包冒烟 → 草稿 Release → 转正（此时创建 tag，ADR-0002）。
// 从 main 触发（而不是推 tag）才能让 Rust 编译缓存落在默认分支、被下次发版复用；tag 由流水线发布时创建。
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { releaseHeadingIndex } from "./release-manifest.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FILES = {
  pkg: "app/package.json",
  tauri: "app/src-tauri/tauri.conf.json",
  cargo: "app/src-tauri/Cargo.toml",
  lock: "app/src-tauri/Cargo.lock",
  changelog: "CHANGELOG.md",
};
const USAGE = `Usage: node scripts/release.mjs <X.Y.Z | patch | minor | major> [--fast] [--dry-run] [--no-publish] [--trailer "K: V"]
  --fast        本地只跑快速门禁（默认完整门禁；CI 在发布前仍会强制完整门禁）
  --dry-run     只改版本号与 CHANGELOG，不跑门禁、不提交
  --no-publish  提交并推送 main，但不触发发布流水线
  --trailer     追加到发版提交的 trailer（可重复）`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    trailer: { type: "string", multiple: true },
    fast: { type: "boolean" },
    "dry-run": { type: "boolean" },
    "no-publish": { type: "boolean" },
    help: { type: "boolean" },
  },
});
if (values.help || positionals.length !== 1) {
  console.log(USAGE);
  process.exit(values.help ? 0 : 1);
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const write = (rel, text) => fs.writeFileSync(path.join(ROOT, rel), text);
const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
const run = (cmd, args, opts = {}) => {
  console.log(`\n$ ${cmd} ${args.join(" ")}`);
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32", ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (${r.status ?? r.error})`);
};
const fail = (msg) => {
  console.error(`\n✖ ${msg}`);
  process.exit(1);
};

function nextVersion(current, spec) {
  if (/^\d+\.\d+\.\d+$/.test(spec)) return spec;
  const [ma, mi, pa] = current.split(".").map(Number);
  if (spec === "major") return `${ma + 1}.0.0`;
  if (spec === "minor") return `${ma}.${mi + 1}.0`;
  if (spec === "patch") return `${ma}.${mi}.${pa + 1}`;
  throw new Error(`Invalid version: ${spec}`);
}

const current = JSON.parse(read(FILES.pkg)).version;
const version = nextVersion(current, positionals[0]);
const tag = `v${version}`;
const dryRun = values["dry-run"];

const branch = git("rev-parse", "--abbrev-ref", "HEAD");
if (branch !== "main") fail(`请在 main 上发版（当前 ${branch}）。`);
if (git("tag", "--list", tag)) fail(`${tag} 已存在。`);
const dirty = git("status", "--porcelain");
if (dirty && !dryRun) fail(`工作区不干净，先提交或清理：\n${dirty}`);

// 1. 版本号（package.json / tauri.conf.json / Cargo.toml 工作区 + Cargo.lock 中的工作区成员）
if (version !== current) {
  for (const rel of [FILES.pkg, FILES.tauri]) {
    write(rel, read(rel).replace(/("version":\s*")[^"]+(")/, `$1${version}$2`));
  }
  write(FILES.cargo, read(FILES.cargo).replace(/^version\s*=\s*"[^"]+"/m, `version = "${version}"`));
  const members = new Set(
    [FILES.cargo, "app/helper/Cargo.toml"]
      .filter((rel) => fs.existsSync(path.join(ROOT, rel)))
      .map((rel) => read(rel).match(/^\[package\][\s\S]*?^name\s*=\s*"([^"]+)"/m)?.[1])
      .filter(Boolean),
  );
  const lock = read(FILES.lock).replace(/(\[\[package\]\]\nname = "([^"]+)"\nversion = )"[^"]+"/g, (m, head, name) =>
    members.has(name) ? `${head}"${version}"` : m,
  );
  write(FILES.lock, lock);
  console.log(`版本 ${current} → ${version}（${[...members].join(", ")}）`);
}

// 2. CHANGELOG：已有 ## vX.Y.Z 段就沿用（手写的用户说明优先）；没有则按上个 tag 以来的提交按类型生成
const SECTIONS = [
  ["feat", "新增"],
  ["fix", "修复"],
  ["perf", "性能"],
];
const changelog = read(FILES.changelog);
if (releaseHeadingIndex(changelog.split(/\r?\n/), version) < 0) {
  const last = git("describe", "--tags", "--abbrev=0");
  const subjects = git("log", `${last}..HEAD`, "--no-merges", "--format=%s")
    .split("\n")
    .filter((s) => s && !s.startsWith("chore(release)"));
  const typeOf = (s) => s.match(/^(\w+)/)?.[1] ?? "";
  const strip = (s) => `- ${s.replace(/^\w+(\([^)]*\))?!?:\s*/, "")}`;
  const blocks = SECTIONS.map(([type, title]) => [title, subjects.filter((s) => typeOf(s) === type)]);
  blocks.push(["工程", subjects.filter((s) => !SECTIONS.some(([type]) => typeOf(s) === type))]);
  const body = blocks
    .filter(([, list]) => list.length)
    .map(([title, list]) => `### ${title}\n${list.map(strip).join("\n")}`)
    .join("\n\n");
  const date = new Date().toISOString().slice(0, 10);
  const marker = changelog.search(/^## v/m);
  write(FILES.changelog, `${changelog.slice(0, marker)}## ${tag} — ${date}\n\n${body || "### 工程\n- 维护更新。"}\n\n${changelog.slice(marker)}`);
  console.log(`CHANGELOG 已按 ${subjects.length} 条提交生成 ${tag} 段，发版前可再润色。`);
}
if (dryRun) {
  console.log("\n--dry-run：已写入版本号与 CHANGELOG，未跑门禁、未提交。");
  process.exit(0);
}

// 3. 门禁：默认完整门禁；--fast 只跑快检（发布流水线仍会复用或等待 main 上的完整 CI，CI 不绿就不会发布）
run("node", ["scripts/check.mjs", ...(values.fast ? ["--fast"] : [])]);

// 4. 提交并推送 main
run("git", ["add", "-u"]);
run("git", ["commit", "-m", `chore(release): ${tag}`, ...(values.trailer ?? []).flatMap((t) => ["--trailer", t])]);
run("git", ["push", "origin", "main"]);

// 5. 从 main 触发发布流水线（同一提交的 CI 会被 preflight 复用或等待）
if (values["no-publish"]) {
  console.log(`\n已推送 main。之后运行：gh workflow run release-app.yml --ref main`);
  process.exit(0);
}
run("gh", ["workflow", "run", "release-app.yml", "--ref", "main"]);
console.log(
  `\n✔ ${tag} 发布流水线已触发：构建 → Apple Silicon 冒烟 → 草稿 → 转正。查看进度：gh run watch $(gh run list --workflow release-app.yml --limit 1 --json databaseId --jq '.[0].databaseId')`,
);
