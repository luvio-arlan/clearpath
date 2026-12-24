import assert from "node:assert/strict";
import test from "node:test";
import { backoffMs, classifyRun, MAX_ATTEMPTS } from "./ci-retry.mjs";

const run = (over = {}) => ({ status: "completed", conclusion: "failure", run_attempt: 1, ...over });
const passed = { conclusion: "success", runner_id: 7, steps: [{}] };
const skipped = { conclusion: "skipped", runner_id: null, steps: [] };
const noRunner = { conclusion: "cancelled", runner_id: 0, steps: [] };
const broken = { conclusion: "failure", runner_id: 7, steps: [{}] };

test("only jobs that never got a runner are retried", () => {
  assert.equal(classifyRun(run(), [passed, noRunner, skipped]), "retry");
  assert.equal(classifyRun(run({ status: "queued", conclusion: null }), [noRunner]), "active");
  assert.equal(classifyRun(run({ conclusion: "success" }), [passed]), "done");
});

test("T2 negative-control: real failures, manual cancellation and exhausted attempts are never retried", () => {
  assert.equal(classifyRun(run(), [broken]), "failed");
  assert.equal(classifyRun(run(), [noRunner, broken]), "failed");
  assert.equal(classifyRun(run({ conclusion: "cancelled" }), [noRunner]), "failed");
  assert.equal(classifyRun(run(), [passed, skipped]), "failed");
  assert.equal(classifyRun(run({ run_attempt: MAX_ATTEMPTS }), [noRunner]), "failed");
});

test("retry delay grows and stays bounded", () => {
  assert.equal(backoffMs(1), 120_000);
  assert.equal(backoffMs(MAX_ATTEMPTS), 900_000);
});
