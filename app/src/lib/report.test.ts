import test from "node:test";
import assert from "node:assert/strict";
import { recover, reportError } from "./report.ts";

function captureWarn(run: () => void): unknown[][] {
  const calls: unknown[][] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => void calls.push(args);
  try {
    run();
  } finally {
    console.warn = original;
  }
  return calls;
}

test("reportError keeps the scope and the error message outside Tauri", () => {
  const calls = captureWarn(() => reportError("stability.load")(new Error("socket closed")));
  assert.deepEqual(calls, [["[stability.load]", "socket closed"]]);
});

test("recover reports the failure and returns the fallback", () => {
  let value: string[] | null = ["stale"];
  const calls = captureWarn(() => {
    value = recover<string[] | null>("nodes.list", null)("timeout");
  });
  assert.equal(value, null);
  assert.deepEqual(calls, [["[nodes.list]", "timeout"]]);
});
