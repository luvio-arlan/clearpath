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
