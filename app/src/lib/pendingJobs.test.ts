import test from "node:test";
import assert from "node:assert/strict";
import { startPendingJob } from "./pendingJobs.ts";

test("a job owns its key synchronously and old completions cannot release its replacement", () => {
  const jobs = new Map<string, symbol>();
  const first = startPendingJob(jobs, "wifi");
  assert.ok(first);
  assert.equal(startPendingJob(jobs, "wifi"), null);
  assert.ok(startPendingJob(jobs, "audit:other-node"));
  jobs.clear();
  const next = startPendingJob(jobs, "wifi");
  assert.ok(next);
  assert.equal(first.finish(), false);
  assert.equal(next.current(), true);
  assert.equal(next.finish(), true);
});
