import { test } from "node:test";
import assert from "node:assert/strict";
import { pageForIndex, pageRange } from "./pagination.ts";

test("all rows remain reachable with bounded pages, even after the results shrink", () => {
  const rows = Array.from({ length: 5001 }, (_, i) => i);
  const seen: number[] = [];
  for (let index = 0; seen.length < rows.length; index++) {
    const { page, start, end } = pageRange(rows.length, index);
    assert.equal(page, index);
    assert.ok(start < end && end - start <= 100);
    seen.push(...rows.slice(start, end));
  }
  assert.deepEqual(seen, rows);
  assert.deepEqual(pageRange(7, 42), { page: 0, last: 0, start: 0, end: 7 });
  assert.deepEqual(pageRange(0, 1), { page: 0, last: 0, start: 0, end: 0 });
});

test("subscription pages reach both edges without leaving the last full page empty", () => {
  assert.deepEqual(pageRange(5000, -1), { page: 0, last: 49, start: 0, end: 100 });
  assert.deepEqual(pageRange(5000, 50), { page: 49, last: 49, start: 4900, end: 5000 });
  assert.deepEqual(pageRange(199, 49), { page: 1, last: 1, start: 100, end: 199 });
});

test("jumping to a match reveals the original index, including exact page boundaries", () => {
  for (const index of [0, 99, 100, 101, 299, 300, 4999, 5000]) {
    const { start, end } = pageRange(5001, pageForIndex(index));
    assert.ok(index >= start && index < end);
  }
  assert.equal(pageForIndex(-1), 0);
});
