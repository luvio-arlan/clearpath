#!/usr/bin/env node
// 提交信息校验：本机 commit-msg 钩子与 CI 共用。用法：
//   node scripts/commit-msg.mjs --file .git/COMMIT_EDITMSG
//   node scripts/commit-msg.mjs --range origin/main..HEAD
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const TYPES = "feat|fix|perf|refactor|style|test|docs|build|ci|chore|revert";
const SUBJECT = new RegExp(`^(?:${TYPES})(?:\\([a-z0-9._/,-]+\\))?!?: \\S`);
const MAX_SUBJECT = 100;

/** 返回问题描述；合规时返回 null。合并提交与 git 自动生成的 fixup/squash 放行。 */
export function checkCommitSubject(subject) {
  if (/^(?:Merge |fixup! |squash! |amend! )/.test(subject)) return null;
  if (!SUBJECT.test(subject)) return `"${subject}" is not a Conventional Commit (type(scope): summary; types: ${TYPES.replaceAll("|", ", ")})`;
  if (subject.length > MAX_SUBJECT) return `"${subject.slice(0, 40)}…" is ${subject.length} chars, max ${MAX_SUBJECT}`;
  return null;
}

function subjectsFromRange(range) {
  const out = execFileSync("git", ["log", "--no-merges", "--format=%s", range], { encoding: "utf8" });
  return out.split("\n").filter(Boolean);
}

function main(argv) {
  const [flag, value] = argv;
  let subjects;
  if (flag === "--file" && value)
    subjects = [
      fs
        .readFileSync(value, "utf8")
        .split("\n")
        .find((l) => l.trim() && !l.startsWith("#")) ?? "",
    ];
  else if (flag === "--range" && value) subjects = subjectsFromRange(value);
  else {
    console.error("Usage: node scripts/commit-msg.mjs --file <path> | --range <a..b>");
    return 2;
  }
  const problems = subjects.map(checkCommitSubject).filter(Boolean);
  for (const p of problems) {
    console.error(
      `[COMMIT_MESSAGE] ${p}.\n  Why: Release notes and changelog sections are generated from commit subjects.\n  Fix: git commit --amend (or rebase -i for older commits) and use e.g. "fix(tray): keep popover above full-screen apps".`,
    );
  }
  if (problems.length === 0) console.log(`commit-msg PASS (${subjects.length} commit${subjects.length === 1 ? "" : "s"})`);
  return problems.length === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
