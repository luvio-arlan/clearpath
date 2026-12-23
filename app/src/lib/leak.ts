import type { LeakCheckResult, LocalShieldStatus } from "../types/telemetry.ts";

export const LEAK_STALE_MS = 5 * 60_000;

/** 结果缺失（切线路 / 重连后会被清空）或超过 5 分钟即需要自动重测。 */
export function leakNeedsCheck(result: LeakCheckResult | null, now: number): boolean {
  if (!result) return true;
  const at = Date.parse(result.checkedAt);
  return !Number.isFinite(at) || now < at || now - at >= LEAK_STALE_MS;
}

export function leakSummary(
  device: Pick<LocalShieldStatus, "exitIpv4" | "ipv6Leak" | "ipv6Status" | "exitIpv6" | "ipv6Summary" | "dnsLeak" | "dnsSummary" | "mode"> | null,
  result: LeakCheckResult | null,
  host: string | null,
) {
  const exitIpv4 = result ? result.exitIpv4 : device?.exitIpv4;
  const routed = Boolean(device && device.mode !== "direct");
  const src = routed ? (result ?? device) : null;
  const ipv6Leak = src ? (src.ipv6Leak ?? null) : null;
  const ipv6Status = src ? (src.ipv6Status ?? null) : null;
  const exitIpv6 = src ? (src.exitIpv6 ?? null) : null;
  const ipv6Summary = src ? (src.ipv6Summary ?? null) : null;
  const dnsLeak = src ? (src.dnsLeak ?? null) : null;
  const dnsSummary = src ? (src.dnsSummary ?? null) : null;
  const matchesVps = routed && host && exitIpv4 && /^\d+(?:\.\d+){3}$/.test(host) ? exitIpv4 === host : null;
  return { exitIpv4, ipv6Leak, ipv6Status, exitIpv6, ipv6Summary, dnsLeak, dnsSummary, matchesVps };
}

export interface Ipv6Presentation {
  tone: "emerald" | "amber" | "rose" | "zinc";
  shortLabel: string;
  label: string;
  detail: string;
  leaked: boolean;
}

export function describeIpv6State(opts: {
  applicable: boolean;
  checking?: boolean;
  hasProfile?: boolean;
  ipv6Leak: boolean | null | undefined;
  ipv6Status?: string | null | undefined;
  exitIpv6?: string | null | undefined;
  ipv6Summary?: string | null | undefined;
}): Ipv6Presentation {
  if (!opts.applicable) {
    return { tone: "zinc", shortLabel: "直连时不适用", label: "不适用", detail: "当前未通过代理线路", leaked: false };
  }
  if (opts.ipv6Status === "region_mismatch" && opts.ipv6Leak == null) {
    return { tone: "amber", shortLabel: "地区待核实", label: "IPv6 地区待核实", detail: opts.ipv6Summary || "请复核双栈分流", leaked: false };
  }
  if (opts.ipv6Leak == null) {
    const wait = opts.checking ? "检测中…" : opts.hasProfile === false ? "未检测" : "暂无法判断";
    return { tone: "zinc", shortLabel: opts.hasProfile ? "暂无法判断" : wait, label: wait, detail: "尚未获得有效的 IPv6 结果", leaked: false };
  }
  const detail = opts.ipv6Summary ? (opts.exitIpv6 ? `${opts.ipv6Summary}（${opts.exitIpv6}）` : opts.ipv6Summary) : null;
  if (opts.ipv6Leak || opts.ipv6Status === "leaked") {
    return { tone: "rose", shortLabel: "检测到风险", label: "检测到泄露", detail: detail ?? "检测到绕过代理的 IPv6 出口", leaked: true };
  }
  if (opts.ipv6Status === "proxy_ipv6") {
    return { tone: "amber", shortLabel: "代理 IPv6", label: "代理 IPv6 出站", detail: detail ?? "经代理节点 IPv6 出站，未泄露本机", leaked: false };
  }
  return { tone: "emerald", shortLabel: "未发现", label: "未发现泄露", detail: detail ?? "本次检测未发现绕行的 IPv6 出口", leaked: false };
}
