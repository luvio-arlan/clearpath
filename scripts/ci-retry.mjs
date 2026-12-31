#!/usr/bin/env node
// GitHub 的 Mac 机器紧张时，任务排队约 15 分钟仍没分到机器会被直接判失败。这里只为这种情况自动重试，真正的失败原样保留。
//   node scripts/ci-retry.mjs retry <run-id>   重跑没分到机器的任务，直到成功、出现真正的失败或用完次数
//   node scripts/ci-retry.mjs wait <run-id>    等待 CI 通过；CI 因没分到机器失败时继续等它被重跑
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const MAX_ATTEMPTS = 8;
const POLL_MS = 30_000;
const MINUTE = 60_000;
/** 重试任务自身最多跑 350 分钟；等待方多留一次重跑的启动时间。 */
const RESTART_GRACE_MS = 30 * MINUTE;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 没分到机器：任务已结束，却没有机器编号，也没有执行过任何步骤。 */
const unassigned = (job) => ["failure", "cancelled"].includes(job.conclusion) && !job.runner_id && !job.steps?.length;

/** 触到单任务超时上限被平台终止：重新排队重跑一次，外部原因（机器慢、网络挂起）比真实失败更常见。 */
const timedOut = (job) => job.conclusion === "timed_out";

/** 可由自动重试兜底的问题：没分到机器，或任务跑满自身超时上限被终止。 */
const retryable = (job) => unassigned(job) || timedOut(job);

/**
 * done：无需处理；active：还在跑；retry：只差机器；failed：真正的失败，或已用完次数。
 * 人工取消的运行结论是 cancelled，不会被重跑。
 */
export function classifyRun(run, jobs) {
  if (run.status !== "completed") return "active";
  if (run.conclusion === "success") return "done";
  if (run.conclusion !== "failure") return "failed";
  const broken = jobs.filter((job) => !["success", "skipped", "neutral"].includes(job.conclusion));
  if (broken.length === 0 || !broken.every(retryable)) return "failed";
  return run.run_attempt < MAX_ATTEMPTS ? "retry" : "failed";
}

/** 第一次等 2 分钟，之后逐步拉长，最多 15 分钟。 */
export const backoffMs = (attempt) => Math.min(15, 2 * attempt) * MINUTE;

const REPO = process.env.GITHUB_REPOSITORY;

/** GitHub API 偶发拒绝时退避再试，避免一次网络抖动中断整个等待。 */
async function gh(args) {
  for (let i = 1; ; i++) {
    try {
      return execFileSync("gh", ["api", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    } catch (error) {
      if (i === 4) throw error;
      await sleep(i * 15_000);
    }
  }
}

async function inspect(id) {
  const run = JSON.parse(await gh([`repos/${REPO}/actions/runs/${id}`]));
  const { jobs } = JSON.parse(await gh([`repos/${REPO}/actions/runs/${id}/jobs?filter=latest&per_page=100`]));
  return { attempt: run.run_attempt, state: classifyRun(run, jobs) };
}

async function settle(id) {
  for (;;) {
    const result = await inspect(id);
    if (result.state !== "active") return result;
    await sleep(POLL_MS);
  }
}

async function retry(id) {
  for (;;) {
    const { attempt, state } = await settle(id);
    console.log(`run ${id} attempt ${attempt}: ${state}`);
    if (state !== "retry") return 0;
    await sleep(backoffMs(attempt));
    // 等待期间可能已有人手动重跑，状态变了就重新判断。
    const latest = await inspect(id);
    if (latest.state !== "retry" || latest.attempt !== attempt) continue;
    await gh(["-X", "POST", `repos/${REPO}/actions/runs/${id}/rerun-failed-jobs`]);
    const deadline = Date.now() + 5 * MINUTE;
    while ((await inspect(id)).attempt === attempt && Date.now() < deadline) await sleep(10_000);
  }
}

async function wait(id) {
  let since = null;
  for (;;) {
    const { attempt, state } = await settle(id);
    if (state === "done") return 0;
    if (state === "failed") {
      console.error(`CI run ${id} attempt ${attempt} failed; refusing to release.`);
      return 1;
    }
    if (since?.attempt !== attempt) {
      since = { attempt, at: Date.now() };
      console.log(`CI run ${id} attempt ${attempt} got no runner; waiting for the automatic retry.`);
    } else if (Date.now() - since.at > RESTART_GRACE_MS) {
      console.error(`CI run ${id} was not restarted in time.`);
      return 1;
    }
    await sleep(POLL_MS);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, id] = process.argv.slice(2);
  const action = { retry, wait }[mode];
  if (!action || !/^\d+$/.test(id ?? "") || !REPO) {
    console.error("Usage: GITHUB_REPOSITORY=owner/name node scripts/ci-retry.mjs <retry|wait> <run-id>");
    process.exitCode = 2;
  } else process.exitCode = await action(id);
}
