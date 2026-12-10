export type LatencyGrade = "good" | "fair" | "slow" | "bad" | "unknown";

/** 全应用唯一延迟分档（跨境线路体感）：≤250 流畅 · ≤400 良好 · ≤500 偏慢 · 其余或超时较差。 */
export function latencyGrade(ms: number | null | undefined): LatencyGrade {
  if (ms == null || !Number.isFinite(ms)) return "unknown";
  if (ms <= 0) return "bad";
  return ms <= 250 ? "good" : ms <= 400 ? "fair" : ms <= 500 ? "slow" : "bad";
}

export const LATENCY_DOT: Record<LatencyGrade, string> = {
  good: "bg-emerald-400",
  fair: "bg-sky-400",
  slow: "bg-amber-400",
  bad: "bg-rose-400",
  unknown: "bg-zinc-500/60",
};

export const LATENCY_TEXT: Record<LatencyGrade, string> = {
  good: "text-emerald-400",
  fair: "text-sky-400",
  slow: "text-amber-400",
  bad: "text-rose-400",
  unknown: "text-zinc-400",
};

export const LATENCY_LABEL: Record<LatencyGrade, string> = {
  good: "流畅",
  fair: "良好",
  slow: "偏慢",
  bad: "较差",
  unknown: "未测",
};
