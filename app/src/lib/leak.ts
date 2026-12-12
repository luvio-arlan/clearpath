import type { LeakCheckResult, LocalShieldStatus } from "../types/telemetry.ts";

export const LEAK_STALE_MS = 5 * 60_000;

/** 结果缺失（切线路 / 重连后会被清空）或超过 5 分钟即需要自动重测。 */
export function leakNeedsCheck(result: LeakCheckResult | null, now: number): boolean {
  if (!result) return true;
  const at = Date.parse(result.checkedAt);
  return !Number.isFinite(at) || now < at || now - at >= LEAK_STALE_MS;
}

export function leakSummary(
  device: Pick<LocalShieldStatus, "exitIpv4" | "ipv6Leak" | "mode"> | null,
  result: LeakCheckResult | null,
  host: string | null
) {
  const exitIpv4 = result ? result.exitIpv4 : device?.exitIpv4;
  const routed = device && device.mode !== "direct";
  const ipv6Leak = routed ? (result ? result.ipv6Leak : device.ipv6Leak) : null;
  const matchesVps = routed && host && exitIpv4 && /^\d+(?:\.\d+){3}$/.test(host) ? exitIpv4 === host : null;
  return { exitIpv4, ipv6Leak, matchesVps };
}
