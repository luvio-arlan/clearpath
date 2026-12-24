import React, { useMemo } from "react";
import { TimeSeriesChart, type ChartBand, type ChartSeries } from "./TimeSeriesChart";
import { buildCurveSegments, formatStabilityTime } from "../../lib/stability";
import { medianInterval } from "../../lib/timeSeries";
import type { StabilityCurvePoint, StabilityRange } from "../../types/telemetry";

const AVG = "#38bdf8";
const P95 = "#f59e0b";
const live = (p: StabilityCurvePoint) => p.observed && p.state !== "offline";

/** 未观测（休眠）返回 undefined → 虚线桥接；断线返回 null → 断开，不跨断线连线。 */
const SERIES: ChartSeries<StabilityCurvePoint>[] = [
  { id: "avg", label: "均值", color: AVG, value: (p) => (!p.observed ? undefined : live(p) ? (p.avgRttMs ?? null) : null), area: true, width: 2, bridge: true },
  { id: "p95", label: "P95", color: P95, value: (p) => (live(p) ? (p.p95RttMs ?? null) : null), width: 1.4, opacity: 0.78 },
];

const formatMs = (v: number) => `${Math.round(v)} ms`;

const Tip: React.FC<{ p: StabilityCurvePoint }> = ({ p }) => {
  if (!p.observed) return <span className="text-zinc-400">未观测 / 休眠</span>;
  if (p.state === "offline" || p.outageCount > 0) {
    return <span className="font-medium text-rose-300">断线{p.lossPct > 0 ? ` · 丢包 ${p.lossPct.toFixed(0)}%` : ""}</span>;
  }
  return (
    <>
      {p.state === "degraded" && <span className="text-amber-300">降级</span>}
      <span className="text-zinc-200">均值 {p.avgRttMs != null ? formatMs(p.avgRttMs) : "--"}</span>
      {p.p95RttMs != null && <span className="text-amber-300">P95 {formatMs(p.p95RttMs)}</span>}
      {p.lossPct > 0 && <span className="text-zinc-400">丢包 {p.lossPct.toFixed(1)}%</span>}
    </>
  );
};

export const StabilityChart: React.FC<{ data: StabilityCurvePoint[]; range: StabilityRange; height?: number }> = React.memo(({ data, range, height = 148 }) => {
  const bands = useMemo<ChartBand[]>(() => {
    if (data.length === 0) return [];
    const half = medianInterval(data) / 2;
    const segs = buildCurveSegments(data);
    const span = (a: number, b: number) => {
      const from = data[a]?.ts;
      const to = data[b]?.ts;
      return from === undefined || to === undefined ? [] : [{ from: from - half, to: to + half }];
    };
    return [
      ...segs.degradedIndices.flatMap((i) => span(i, i).map((r) => ({ ...r, fill: "var(--stability-degraded-band)" }))),
      ...segs.outageRanges.flatMap(([a, b]) => span(a, b).map((r) => ({ ...r, fill: "var(--stability-outage-band)", edge: "var(--stability-outage-stroke)" }))),
    ];
  }, [data]);

  if (data.length < 2) {
    return (
      <div className="flex items-center justify-center rounded-xl border border-dashed border-hairline bg-well text-[12px] text-zinc-400" style={{ height }}>
        正在累积稳定性曲线样本…
      </div>
    );
  }
  return (
    <TimeSeriesChart
      label="延迟稳定性曲线"
      data={data}
      series={SERIES}
      height={height}
      floor={50}
      gapMs={Number.POSITIVE_INFINITY}
      bands={bands}
      formatValue={formatMs}
      formatTime={(ts) => formatStabilityTime(ts, range)}
      timeAxis
      tooltip={(p) => <Tip p={p} />}
    />
  );
});
