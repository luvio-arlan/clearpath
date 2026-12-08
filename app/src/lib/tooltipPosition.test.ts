import assert from "node:assert/strict";
import test from "node:test";
import { computeTooltipLayout } from "./tooltipPosition.ts";

test("computeTooltipLayout prefers above anchor and clamps horizontal edges", () => {
  const center = computeTooltipLayout({ left: 300, top: 200, width: 40, height: 28 }, 120, 32, 1000, 700);
  assert.equal(center.placement, "top");
  assert.equal(center.left, 260);
  assert.equal(center.top, 159);

  const rightEdge = computeTooltipLayout({ left: 950, top: 200, width: 40, height: 28 }, 160, 32, 1000, 700);
  assert.equal(rightEdge.left, 830);

  const leftEdge = computeTooltipLayout({ left: 4, top: 200, width: 20, height: 28 }, 160, 32, 1000, 700);
  assert.equal(leftEdge.left, 10);
});

test("computeTooltipLayout flips below when anchor is near top titlebar", () => {
  const topBar = computeTooltipLayout({ left: 400, top: 12, width: 80, height: 32 }, 180, 36, 1000, 700);
  assert.equal(topBar.placement, "bottom");
  assert.equal(topBar.top, 53);
});
