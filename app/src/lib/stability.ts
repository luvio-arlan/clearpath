import type {
  IncidentKind,
  IncidentStatus,
  NodeState,
  StabilityCurvePoint,
  StabilityRange,
  StabilityReport,
} from "../types/telemetry";

const pad2 = (n: number): string => String(n).padStart(2, "0");

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0m";
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const days = Math.floor(totalSec / 86_400);
  const hours = Math.floor((totalSec % 86_400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return secs > 0 && mins < 10 ? `${mins}m ${secs}s` : `${mins}m`;
}

export function formatUptimePct(pct?: number | null): string {
  if (pct == null || !Number.isFinite(pct)) return "--";
  if (pct >= 99.995) return "100%";
  return `${pct.toFixed(2)}%`;
}

export function formatStabilityTime(ts: number, range: StabilityRange | string): string {
  const d = new Date(ts);
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const md = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  if (range === "24h") return hm;
  if (range === "7d") return `${md} ${hm}`;
  return `${md} ${pad2(d.getHours())}:00`;
}

export function formatIncidentWindow(startedAt: number, endedAt?: number | null): string {
  const fmt = (ts: number) => {
    const d = new Date(ts);
    return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  };
  if (endedAt == null) return `${fmt(startedAt)} ~ 持续中`;
  const s = new Date(startedAt);
  const e = new Date(endedAt);
  const sameDay = s.getFullYear() === e.getFullYear() && s.getMonth() === e.getMonth() && s.getDate() === e.getDate();
  return sameDay
    ? `${fmt(startedAt)} ~ ${pad2(e.getHours())}:${pad2(e.getMinutes())}`
    : `${fmt(startedAt)} ~ ${fmt(endedAt)}`;
}

export function describeNodeState(state?: NodeState | null): {
  label: string;
  badgeStatus: "optimal" | "degraded" | "critical";
} {
  if (state === "offline") return { label: "断线离线", badgeStatus: "critical" };
  if (state === "degraded") return { label: "链路降级", badgeStatus: "degraded" };
  return { label: "运行正常", badgeStatus: "optimal" };
}

export function describeIncidentBadge(
  status: IncidentStatus,
  kind: IncidentKind
): { label: string; tone: "rose" | "amber" | "emerald" | "zinc" } {
  if (status === "ongoing") {
    return { label: kind === "offline" ? "断线进行中" : "降级进行中", tone: kind === "offline" ? "rose" : "amber" };
  }
  if (status === "interrupted_by_exit") {
    return { label: "退出前未恢复", tone: "zinc" };
  }
  if (status === "interrupted_by_sleep") {
    return { label: "休眠前异常", tone: "zinc" };
  }
  return kind === "offline"
    ? { label: "断线已恢复", tone: "rose" }
    : { label: "降级已恢复", tone: "amber" };
}

export interface CurveSegments {
  primarySegments: number[][];
  secondarySegments: number[][];
  unobservedBridges: Array<[number, number]>;
  outageRanges: Array<[number, number]>;
  degradedIndices: number[];
}

export function buildCurveSegments(points: readonly StabilityCurvePoint[]): CurveSegments {
  const primarySegments: number[][] = [];
  const secondarySegments: number[][] = [];
  const unobservedBridges: Array<[number, number]> = [];
  const outageRanges: Array<[number, number]> = [];
  const degradedIndices: number[] = [];

  let curPrimary: number[] = [];
  let curSecondary: number[] = [];
  let outageStart: number | null = null;
  let lastValidIdx: number | null = null;
  let sawUnobserved = false;
  let sawOutageSinceValid = false;

  const flushLines = () => {
    if (curPrimary.length > 0) {
      primarySegments.push(curPrimary);
      curPrimary = [];
    }
    if (curSecondary.length > 0) {
      secondarySegments.push(curSecondary);
      curSecondary = [];
    }
  };

  points.forEach((pt, idx) => {
    const isOffline = pt.observed && (pt.state === "offline" || pt.outageCount > 0 || pt.avgRttMs == null);
    if (isOffline) {
      if (outageStart === null) outageStart = idx;
      sawOutageSinceValid = true;
      sawUnobserved = false;
    } else if (outageStart !== null) {
      outageRanges.push([outageStart, idx - 1]);
      outageStart = null;
    }
    if (pt.observed && pt.state === "degraded") {
      degradedIndices.push(idx);
    }

    if (!pt.observed) {
      sawUnobserved = true;
      flushLines();
      return;
    }
    if (pt.state === "offline" || pt.avgRttMs == null || !Number.isFinite(pt.avgRttMs)) {
      flushLines();
      return;
    }
    if (sawUnobserved && !sawOutageSinceValid && lastValidIdx !== null) {
      unobservedBridges.push([lastValidIdx, idx]);
    }
    sawUnobserved = false;
    sawOutageSinceValid = false;
    lastValidIdx = idx;

    curPrimary.push(idx);
    if (pt.p95RttMs != null && Number.isFinite(pt.p95RttMs)) {
      curSecondary.push(idx);
    } else if (curSecondary.length > 0) {
      secondarySegments.push(curSecondary);
      curSecondary = [];
    }
  });

  flushLines();
  if (outageStart !== null) {
    outageRanges.push([outageStart, points.length - 1]);
  }
  return { primarySegments, secondarySegments, unobservedBridges, outageRanges, degradedIndices };
}

/** 重新加载失败时，只有仍属于所请求节点与时段的旧报告可以留着，否则会在新时段的坐标下画旧数据。 */
export function keepReportAfterFailure(report: StabilityReport | null, nodeId: string, range: StabilityRange): StabilityReport | null {
  return report?.nodeId === nodeId && report.range === range ? report : null;
}
