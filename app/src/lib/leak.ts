import type { LeakCheckResult } from "../types/telemetry.ts";

export const LEAK_STALE_MS = 5 * 60_000;

/** 结果缺失（切线路 / 重连后会被清空）或超过 5 分钟即需要自动重测。 */
export function leakNeedsCheck(result: LeakCheckResult | null, now: number): boolean {
  if (!result) return true;
  const at = Date.parse(result.checkedAt);
  return !Number.isFinite(at) || now - at >= LEAK_STALE_MS;
}
