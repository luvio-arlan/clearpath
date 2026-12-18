import test from "node:test";
import assert from "node:assert/strict";
import { dragBounds, moveItem, normalizeNodeName, renameNodeInList, reorderNodesByIds, resolveDropIndex } from "./nodeOrder.ts";
import { filterNodes } from "./nodeFilter.ts";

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
    ["c", "a", "b", "d"],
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

test("normalizeNodeName and renameNodeInList sanitize, clamp, and update city & name", () => {
  assert.equal(normalizeNodeName("  LA\n落地机\t "), "LA落地机");
  assert.equal(normalizeNodeName(" \n\t "), "");
  assert.equal([...normalizeNodeName("测".repeat(80))].length, 64);

  const items = [
    { id: "a", city: "Los Angeles", name: "🇺🇸 Los Angeles · ISP", host: "1.1.1.1" },
    { id: "b", city: "Los Angeles", name: "🇺🇸 Los Angeles · ISP", host: "2.2.2.2" },
  ];
  const updated = renameNodeInList(items, "a", "  LA · AI 落地  ");
  assert.deepEqual(updated[0], { id: "a", city: "LA · AI 落地", name: "LA · AI 落地", host: "1.1.1.1" });
  assert.deepEqual(updated[1], items[1]);
  assert.deepEqual(renameNodeInList(items, "a", "   "), items);
});

test("dragBounds steps by the neighbouring row and clamps to the list edges", () => {
  const spans = [
    { top: 0, bottom: 52 },
    { top: 56, bottom: 108 },
    { top: 112, bottom: 164 },
  ];
  assert.deepEqual(dragBounds(spans, 0), { stepY: 56, minDeltaY: -4, maxDeltaY: 116, originCenter: 26 });
  assert.deepEqual(dragBounds(spans, 2), { stepY: 56, minDeltaY: -116, maxDeltaY: 4, originCenter: 138 });
  assert.equal(dragBounds([{ top: 10, bottom: 40 }], 0)?.stepY, 34);
  assert.equal(dragBounds(spans, 3), null);
  assert.equal(dragBounds([], 0), null);
});

test("filterNodes matches city, host IP, region code, and exit tags case-insensitively", () => {
  const items = [
    { id: "a", city: "Los Angeles", name: "🇺🇸 Los Angeles · Primary", host: "203.0.113.10", flag: "🇺🇸" },
    { id: "b", city: "Tokyo", name: "🇯🇵 Tokyo · IPLC", host: "198.51.100.20", flag: "🇯🇵" },
    { id: "c", city: "San Jose", name: "🇺🇸 San Jose", host: "198.51.100.30", flag: "🇺🇸" },
  ];
  const tags = { a: "AI 出口", c: "出口" };

  assert.equal(filterNodes(items, "  ", tags).length, 3);
  assert.deepEqual(
    filterNodes(items, "198.51.100.20", tags).map((n) => n.id),
    ["b"],
  );
  assert.deepEqual(
    filterNodes(items, "jp", tags).map((n) => n.id),
    ["b"],
  );
  assert.deepEqual(
    filterNodes(items, "ai 出口", tags).map((n) => n.id),
    ["a"],
  );
  assert.deepEqual(
    filterNodes(items, "us", tags).map((n) => n.id),
    ["a", "c"],
  );
  assert.equal(filterNodes(items, "nonexistent", tags).length, 0);
});
