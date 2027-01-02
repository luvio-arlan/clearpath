import test from "node:test";
import assert from "node:assert/strict";
import { createNativeSurface } from "./nativeTraffic.ts";

test("a pending native paint cannot replace an inspection, overlay, resized chart or disposed surface", async () => {
  const states: boolean[] = [];
  const frames: number[] = [];
  const replies: Array<(ok: boolean) => void> = [];
  const surface = createNativeSurface<number>(
    (frame) => {
      frames.push(frame ?? -1);
      return new Promise((resolve) => replies.push(resolve));
    },
    (v) => states.push(v),
    () => {
      throw new Error("unexpected fallback");
    },
  );
  assert.ok(surface.paint(1));
  surface.clear();
  replies[0]?.(true);
  await Promise.resolve();
  assert.ok(!states.includes(true));
  assert.ok(surface.paint(2));
  replies[2]?.(true);
  await Promise.resolve();
  assert.equal(states[states.length - 1], true);
  surface.clear();
  assert.equal(states[states.length - 1], false);
  surface.clear();
  assert.deepEqual(frames, [1, -1, 2, -1]);
});

test("native failure returns to web rendering once and stops further submissions", async () => {
  let fallback = 0;
  const surface = createNativeSurface<number>(
    async () => false,
    () => {},
    () => {
      fallback++;
    },
  );
  assert.ok(surface.paint(1));
  await Promise.resolve();
  assert.equal(fallback, 1);
  assert.equal(surface.paint(2), false);
});

test("an out-of-order failure cannot clear a newer accepted native frame", async () => {
  const replies: Array<(ok: boolean) => void> = [];
  const states: boolean[] = [];
  let failures = 0;
  const surface = createNativeSurface<number>(
    () => new Promise((resolve) => replies.push(resolve)),
    (shown) => states.push(shown),
    () => {
      failures++;
    },
  );
  surface.paint(10);
  surface.paint(11);
  assert.deepEqual(states, []);
  replies[1]?.(true);
  replies[0]?.(false);
  await Promise.resolve();
  assert.equal(failures, 0);
  assert.deepEqual(states, [true]);
  assert.ok(surface.active());
  surface.clear();
  assert.deepEqual(states, [true, false]);
});
