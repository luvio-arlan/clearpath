import test from "node:test";
import assert from "node:assert/strict";
import { placeFloating, placeSideFloating } from "./floating.ts";

test("placeFloating opens below when room fits, otherwise flips above", () => {
  const below = placeFloating({ top: 100, left: 20, width: 200, height: 40 }, { width: 1140, height: 780 }, { minWidth: 220, maxHeight: 300 });
  assert.equal(below.side, "bottom");
  assert.equal(below.top, 146);
  assert.equal(below.width, 220);

  const above = placeFloating({ top: 680, left: 20, width: 200, height: 40 }, { width: 1140, height: 780 }, { minWidth: 220, maxHeight: 300 });
  assert.equal(above.side, "top");
  assert.ok(above.top < 680);
});

test("placeSideFloating opens to the right of sidebar, clamps vertically, and falls back on narrow viewports", () => {
  const normal = placeSideFloating(
    { top: 320, left: 20, width: 224, height: 54 },
    { width: 1140, height: 780 },
    { minWidth: 316, maxHeight: 460, contentHeight: 380 },
  );
  assert.equal(normal.side, "right");
  assert.equal(normal.left, 254);
  assert.equal(normal.top, 312);
  assert.equal(normal.width, 316);

  const clampedBottom = placeSideFloating(
    { top: 520, left: 20, width: 224, height: 54 },
    { width: 940, height: 640 },
    { minWidth: 316, maxHeight: 460, contentHeight: 420 },
  );
  assert.equal(clampedBottom.side, "right");
  assert.ok(clampedBottom.top + 420 <= 640 - 8);
  assert.ok(clampedBottom.top >= 8);

  const narrowFallback = placeSideFloating({ top: 200, left: 20, width: 224, height: 54 }, { width: 420, height: 640 }, { minWidth: 316, maxHeight: 460 });
  assert.notEqual(narrowFallback.side, "right");
});
