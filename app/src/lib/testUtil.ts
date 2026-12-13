import assert from "node:assert/strict";

/** 测试专用：断言值存在并收窄类型，代替非空断言 `!`。 */
export function present<T>(value: T | null | undefined): T {
  assert.ok(value !== null && value !== undefined, "expected a value");
  return value;
}
