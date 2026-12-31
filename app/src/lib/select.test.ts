import test from "node:test";
import assert from "node:assert/strict";
import { menuIndices, nextEnabled, optionRows, resolveActive } from "./select.ts";

test("menu windows cover both scroll extremes and pin an offscreen keyboard selection once", () => {
  assert.deepEqual(menuIndices(0, 0, 320, -1), []);
  for (const top of [0, 13, 1400, 80_560, 159_680, 300_000]) {
    for (const active of [-1, 0, 123, 4999]) {
      const rows = menuIndices(5000, top, 320, active);
      assert.ok(rows.length <= 25);
      assert.deepEqual(
        [...new Set(rows)].sort((a, b) => a - b),
        rows,
      );
      assert.ok(rows.every((i) => i >= 0 && i < 5000));
      if (active >= 0) assert.ok(rows.includes(active));
      const first = Math.min(Math.floor(top / 32), 4990);
      for (let i = first; i < first + 10; i++) assert.ok(rows.includes(i));
    }
  }
});

test("select keys cannot collide with actual names or change when searching by multiple terms", () => {
  const options = [{ value: "Test" }, { value: "Test#2" }, { value: "Test", hint: "中转 HK" }, { value: "Test#1" }];
  const rows = optionRows(options, true, "");
  assert.equal(new Set(rows.map((r) => r.key)).size, 5);
  assert.equal(rows[0]?.optionIndex, -1);
  assert.deepEqual(optionRows(options, true, "hk 中转 TEST"), [rows[3]]);
  assert.deepEqual(optionRows(options, true, "none"), []);
});

test("a removed or newly disabled option never receives keyboard focus", () => {
  const rows = optionRows([{ value: "A" }, { value: "B", disabled: true }, { value: "C" }], false, "");
  assert.equal(resolveActive(rows, "missing", 2), 2);
  assert.equal(resolveActive(rows, rows[1]?.key ?? null, 1), 0);
  assert.equal(nextEnabled(rows, 0, 1), 2);
  assert.equal(nextEnabled(rows, 2, -1), 0);
  assert.equal(nextEnabled(rows, 2, 1), 0);
  assert.equal(nextEnabled(rows, -1, -1), 2);
  assert.equal(nextEnabled(rows, -1, 1), 0);
  assert.equal(nextEnabled([], -1, 1), -1);
  assert.equal(resolveActive(optionRows([{ value: "A", disabled: true }], false, ""), null, 0), -1);
});
