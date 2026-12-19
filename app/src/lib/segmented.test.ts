import test from "node:test";
import assert from "node:assert/strict";
import { segmentIndex } from "./segmented.ts";

test("radio navigation wraps, supports Home and End, and leaves Tab to the window", () => {
  assert.equal(segmentIndex("ArrowLeft", 0, 3), 2);
  assert.equal(segmentIndex("ArrowDown", 2, 3), 0);
  assert.equal(segmentIndex("Home", 2, 3), 0);
  assert.equal(segmentIndex("End", 0, 3), 2);
  assert.equal(segmentIndex("Tab", 1, 3), null);
  assert.equal(segmentIndex("Home", 0, 0), null);
});

test("keyboard navigation skips unavailable options, including both ends", () => {
  const disabled = [true, false, true, false, true];
  assert.equal(segmentIndex("Home", 3, 5, disabled), 1);
  assert.equal(segmentIndex("End", 1, 5, disabled), 3);
  assert.equal(segmentIndex("ArrowLeft", 1, 5, disabled), 3);
  assert.equal(segmentIndex("ArrowDown", 1, 5, disabled), 3);
  assert.equal(segmentIndex("ArrowRight", 0, 2, [false, true]), 0);
  assert.equal(segmentIndex("Home", 0, 2, [true, true]), null);
});
