import assert from "node:assert/strict";
import test from "node:test";
import { computeTooltipLayout, overflowTip, tooltipAnchor } from "./tooltipPosition.ts";

test("labels only need an overlay when the displayed name is clipped", () => {
  const name = { scrollWidth: 160, clientWidth: 160, textContent: "  测试线路  " };
  assert.equal(overflowTip(name), "");
  assert.equal(overflowTip({ ...name, clientWidth: 159 }), "测试线路");
  assert.equal(overflowTip({ ...name, clientWidth: 0 }), "");
});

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

test("tall rows anchor the tooltip at the pointer instead of the row edge", () => {
  const row = { left: 20, top: 230, width: 820, height: 180 };
  const tip = computeTooltipLayout(tooltipAnchor(row, { x: 300, y: 320 }), 300, 70, 1000, 800);
  assert.equal(tip.placement, "top");
  assert.ok(320 - (tip.top + 70) <= 20, "浮层底边应紧贴鼠标上方");
  assert.ok(tip.top > row.top, "不应越过本行盖到上一行");
  const button = { left: 300, top: 200, width: 40, height: 28 };
  assert.deepEqual(tooltipAnchor(button, { x: 310, y: 210 }), button);
  assert.deepEqual(tooltipAnchor(row, null), row);
  assert.deepEqual(tooltipAnchor(row, { x: 5, y: 5 }), row);
});
