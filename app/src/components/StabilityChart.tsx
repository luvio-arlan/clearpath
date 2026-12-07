import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import type { StabilityCurvePoint, StabilityRange } from "../types/telemetry";
import { buildCurveSegments, formatStabilityTime } from "../lib/stability";

interface StabilityChartProps {
  data: StabilityCurvePoint[];
  range: StabilityRange;
  height?: number;
}

function buildSmoothSegment(
  points: Array<{ x: number; y: number }>,
  minY: number,
  maxY: number,
): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  const clampY = (y: number) => Math.max(minY, Math.min(maxY, y));
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = clampY(p1.y + (p2.y - p0.y) / 6);
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = clampY(p2.y - (p3.y - p1.y) / 6);
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

export const StabilityChart: React.FC<StabilityChartProps> = React.memo(({
  data,
  range,
  height = 148,
}) => {
  const uid = useId().replace(/:/g, "");
  const wrapRef = useRef<HTMLDivElement>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const hasData = data.length > 0;
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const w = Math.round(el.clientWidth);
      if (w > 0) setMeasuredWidth((prev) => (prev === w ? prev : w));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasData]);

  const width = Math.max(120, measuredWidth ?? 620);
  const padX = 6;
  const padTop = 14;
  const padBottom = 10;
  const innerW = width - padX * 2;
  const innerH = height - padTop - padBottom;
  const bottomY = padTop + innerH;

  const geometry = useMemo(() => {
    if (data.length === 0) {
      return {
        maxVal: 0,
        firstTs: 0,
        spanTs: 0,
        xs: [] as number[],
        primaryPaths: [] as Array<{ line: string; area: string; single?: { x: number; y: number } }>,
        secondaryPaths: [] as string[],
        bridgeLines: [] as Array<{ x1: number; y1: number; x2: number; y2: number }>,
        outageRects: [] as Array<{ x: number; w: number }>,
        degradedRects: [] as Array<{ x: number; w: number }>,
      };
    }
    let maxVal = 0;
    for (const pt of data) {
      if (pt.avgRttMs != null && Number.isFinite(pt.avgRttMs)) maxVal = Math.max(maxVal, pt.avgRttMs);
      if (pt.p95RttMs != null && Number.isFinite(pt.p95RttMs)) maxVal = Math.max(maxVal, pt.p95RttMs);
    }
    maxVal = Math.max(maxVal * 1.18, 20);

    const firstTs = data[0].ts;
    const lastTs = data[data.length - 1].ts;
    const spanTs = Math.max(0, lastTs - firstTs);
    const xs = data.map((pt, idx) =>
      spanTs > 0
        ? padX + ((pt.ts - firstTs) / spanTs) * innerW
        : data.length > 1
          ? padX + (idx / (data.length - 1)) * innerW
          : padX + innerW / 2,
    );
    const xAt = (idx: number) => xs[idx] ?? padX;
    const yAt = (val: number) => padTop + innerH - (val / maxVal) * innerH;
    const segs = buildCurveSegments(data);

    const primaryPaths = segs.primarySegments.map((indices) => {
      const pts = indices.map((i) => ({ x: xAt(i), y: yAt(data[i].avgRttMs ?? 0) }));
      const line = buildSmoothSegment(pts, padTop, bottomY);
      const area =
        pts.length > 1
          ? `${line} L ${pts[pts.length - 1].x.toFixed(1)} ${bottomY} L ${pts[0].x.toFixed(1)} ${bottomY} Z`
          : "";
      return { line, area, single: pts.length === 1 ? pts[0] : undefined };
    });

    const secondaryPaths = segs.secondarySegments
      .filter((indices) => indices.length > 1)
      .map((indices) =>
        buildSmoothSegment(
          indices.map((i) => ({ x: xAt(i), y: yAt(data[i].p95RttMs ?? 0) })),
          padTop,
          bottomY,
        ),
      );

    const bridgeLines = segs.unobservedBridges.map(([a, b]) => ({
      x1: xAt(a),
      y1: yAt(data[a].avgRttMs ?? 0),
      x2: xAt(b),
      y2: yAt(data[b].avgRttMs ?? 0),
    }));

    const approxStep = data.length > 1 ? innerW / Math.max(12, data.length - 1) : 14;
    const minBand = Math.min(20, Math.max(6, approxStep * 0.6));
    const outageRects = segs.outageRanges.map(([s, e]) => {
      const left = Math.max(padX, xAt(s) - minBand / 2);
      const right = Math.min(width - padX, xAt(e) + minBand / 2);
      return { x: left, w: Math.max(4, right - left) };
    });

    const degradedRects = segs.degradedIndices.map((idx) => {
      const left = Math.max(padX, xAt(idx) - minBand / 2);
      const right = Math.min(width - padX, xAt(idx) + minBand / 2);
      return { x: left, w: Math.max(3, right - left) };
    });

    return { maxVal, firstTs, spanTs, xs, primaryPaths, secondaryPaths, bridgeLines, outageRects, degradedRects };
  }, [data, innerW, innerH, bottomY, width]);

  if (data.length === 0) {
    return (
      <div
        className="flex items-center justify-center rounded-xl border border-dashed border-white/10 bg-black/25 text-[12px] text-zinc-400"
        style={{ height }}
      >
        正在累积稳定性曲线样本…
      </div>
    );
  }

  const active = hoverIdx != null && data[hoverIdx] ? data[hoverIdx] : null;
  const activeX = hoverIdx != null ? (geometry.xs[hoverIdx] ?? null) : null;
  const activeY =
    active && active.observed && active.state !== "offline" && active.avgRttMs != null && geometry.maxVal > 0
      ? padTop + innerH - (active.avgRttMs / geometry.maxVal) * innerH
      : null;

  const firstTs = data[0].ts;
  const lastTs = data[data.length - 1].ts;
  const midTs = Math.round((firstTs + lastTs) / 2);

  return (
    <div ref={wrapRef} className="relative w-full select-none">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full overflow-visible"
        style={{ height }}
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          if (data.length < 2) return;
          const rect = e.currentTarget.getBoundingClientRect();
          if (rect.width <= 0) return;
          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left - padX) / Math.max(1, rect.width - padX * 2)));
          if (geometry.spanTs > 0) {
            const targetTs = geometry.firstTs + ratio * geometry.spanTs;
            let best = 0;
            let bestDist = Math.abs(data[0].ts - targetTs);
            for (let i = 1; i < data.length; i++) {
              const dist = Math.abs(data[i].ts - targetTs);
              if (dist < bestDist) {
                bestDist = dist;
                best = i;
              }
            }
            setHoverIdx(best);
          } else {
            setHoverIdx(Math.round(ratio * (data.length - 1)));
          }
        }}
      >
        <defs>
          <linearGradient id={`st-grad-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.28" />
            <stop offset="88%" stopColor="#38bdf8" stopOpacity="0.02" />
            <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
          </linearGradient>
        </defs>

        {[0.25, 0.5, 0.75].map((r) => {
          const y = padTop + innerH * r;
          return (
            <line
              key={r}
              x1={padX}
              x2={width - padX}
              y1={y}
              y2={y}
              stroke="var(--chart-grid)"
              strokeDasharray="3 4"
              strokeWidth="1"
            />
          );
        })}

        {geometry.degradedRects.map((rect, i) => (
          <rect
            key={`deg-${i}`}
            x={rect.x}
            y={padTop}
            width={rect.w}
            height={innerH}
            rx={2}
            fill="var(--stability-degraded-band)"
          />
        ))}

        {geometry.outageRects.map((rect, i) => (
          <g key={`out-${i}`}>
            <rect
              x={rect.x}
              y={padTop}
              width={rect.w}
              height={innerH}
              rx={2}
              fill="var(--stability-outage-band)"
            />
            <line
              x1={rect.x}
              x2={rect.x + rect.w}
              y1={bottomY}
              y2={bottomY}
              stroke="var(--stability-outage-stroke)"
              strokeWidth="2.5"
            />
          </g>
        ))}

        {geometry.bridgeLines.map((b, i) => (
          <line
            key={`br-${i}`}
            x1={b.x1}
            y1={b.y1}
            x2={b.x2}
            y2={b.y2}
            stroke="#38bdf8"
            strokeWidth="1.5"
            strokeDasharray="3 4"
            opacity={0.42}
          />
        ))}

        {geometry.primaryPaths.map((seg, i) => (
          <g key={`p-${i}`}>
            {seg.area && <path d={seg.area} fill={`url(#st-grad-${uid})`} />}
            {seg.line && (
              <path
                d={seg.line}
                fill="none"
                stroke="#38bdf8"
                strokeWidth="2"
                strokeLinecap="round"
              />
            )}
            {seg.single && (
              <circle cx={seg.single.x} cy={seg.single.y} r="2.8" fill="#38bdf8" />
            )}
          </g>
        ))}

        {geometry.secondaryPaths.map((line, i) => (
          <path
            key={`s-${i}`}
            d={line}
            fill="none"
            stroke="#f59e0b"
            strokeWidth="1.4"
            strokeLinecap="round"
            opacity={0.78}
          />
        ))}

        {geometry.maxVal > 0 &&
          [0.25, 0.5, 0.75].map((ratio) => (
            <text
              key={ratio}
              x={padX + 2}
              y={padTop + innerH * ratio - 3}
              fontSize="11"
              fill="var(--chart-axis)"
              stroke="var(--chart-dot-fill)"
              strokeWidth="3"
              paintOrder="stroke"
              className="font-mono-num"
            >
              {Math.round(geometry.maxVal * (1 - ratio))} ms
            </text>
          ))}

        {activeX != null && (
          <line
            x1={activeX}
            x2={activeX}
            y1={padTop}
            y2={bottomY}
            stroke="var(--chart-cursor)"
            strokeWidth="1"
            strokeDasharray="2 3"
          />
        )}

        {activeX != null && activeY != null && (
          <circle
            cx={activeX}
            cy={activeY}
            r="3.6"
            fill="var(--chart-dot-fill)"
            stroke="#38bdf8"
            strokeWidth="2"
          />
        )}
      </svg>

      <div className="mt-1 flex items-center justify-between font-mono-num text-[11px] text-zinc-500">
        <span>{formatStabilityTime(firstTs, range)}</span>
        {data.length > 2 && <span>{formatStabilityTime(midTs, range)}</span>}
        <span>{formatStabilityTime(lastTs, range)}</span>
      </div>

      {active && (
        <div
          className="pointer-events-none absolute right-2 top-1 rounded-lg px-2.5 py-1 text-[11px] shadow-xl backdrop-blur-md"
          style={{
            background: "var(--tooltip-bg)",
            border: "1px solid var(--tooltip-border)",
          }}
        >
          <div className="flex flex-wrap items-center gap-2.5 font-mono-num">
            <span className="text-zinc-400">{formatStabilityTime(active.ts, range)}</span>
            {!active.observed ? (
              <span className="text-zinc-400">未观测 / 休眠</span>
            ) : active.state === "offline" || active.outageCount > 0 ? (
              <span className="font-medium text-rose-300">
                断线{active.lossPct > 0 ? ` · 丢包 ${active.lossPct.toFixed(0)}%` : ""}
              </span>
            ) : (
              <>
                {active.state === "degraded" && <span className="text-amber-300">降级</span>}
                <span className="text-zinc-200">
                  均值 {active.avgRttMs != null ? `${Math.round(active.avgRttMs)} ms` : "--"}
                </span>
                {active.p95RttMs != null && (
                  <span className="text-amber-300">P95 {Math.round(active.p95RttMs)} ms</span>
                )}
                {active.lossPct > 0 && (
                  <span className="text-zinc-400">丢包 {active.lossPct.toFixed(1)}%</span>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
