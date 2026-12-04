import test from "node:test";
import assert from "node:assert/strict";
import { moveItem, reorderNodesByIds, resolveDropIndex } from "./nodeOrder.ts";

test("moveItem shifts elements cleanly and ignores out-of-range moves", () => {
  assert.deepEqual(moveItem(["a", "b", "c"], 0, 2), ["b", "c", "a"]);
  assert.deepEqual(moveItem(["a", "b", "c"], 2, 0), ["c", "a", "b"]);
  assert.deepEqual(moveItem(["a", "b", "c"], 1, 1), ["a", "b", "c"]);
  assert.deepEqual(moveItem(["a", "b"], -1, 1), ["a", "b"]);
  assert.deepEqual(moveItem(["a", "b"], 0, 5), ["a", "b"]);
});

test("reorderNodesByIds deduplicates, ignores unknown ids, and preserves missing nodes", () => {
  const items = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  const out = reorderNodesByIds(items, ["c", "ghost", "c", "a"]);
  assert.deepEqual(
    out.map((item) => item.id),
    ["c", "a", "b", "d"]
  );
});

test("resolveDropIndex crosses item midpoints cleanly without jitter", () => {
  const spans = [
    { top: 0, bottom: 52 },
    { top: 56, bottom: 108 },
    { top: 112, bottom: 164 },
  ];
  assert.equal(resolveDropIndex(70, spans, 0), 0);
  assert.equal(resolveDropIndex(84, spans, 0), 1);
  assert.equal(resolveDropIndex(140, spans, 0), 2);
  assert.equal(resolveDropIndex(80, spans, 2), 1);
  assert.equal(resolveDropIndex(20, spans, 2), 0);
});
