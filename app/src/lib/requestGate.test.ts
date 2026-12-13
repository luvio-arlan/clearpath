import test from "node:test";
import assert from "node:assert/strict";
import { requestGate } from "./requestGate.ts";

test("coalesces concurrent catalog reads and ignores an old completion during a replacement", () => {
  const gate = requestGate();
  const first = gate.start();
  assert.ok(first);
  assert.ok(first.current());
  assert.equal(gate.start(), null);
  const forced = gate.start(true);
  assert.equal(first.current(), false);
  first.finish();
  assert.ok(forced);
  assert.ok(forced.current());
  assert.equal(gate.start(), null);
  forced.finish();
  assert.ok(gate.start());
});

test("switching a line or log level invalidates every late callback", () => {
  const gate = requestGate();
  const old = gate.start();
  gate.invalidate();
  const next = gate.start();
  assert.equal(old?.current(), false);
  old?.finish();
  assert.ok(next?.current());
});
