import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { buildMirrorGeometry, nearestIndex } from "../lib/trafficChart";
import { formatSpeedInline } from "../lib/format";

export const DOWN_COLOR = "#10b981";
export const UP_COLOR = "#38bdf8";

interface TrafficChartProps {
  data: Array<{ ts: number; down: number; up: number }>;
  height: number;
}

const clock = (ts: number) => new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** 镜像流量图：下行在中线之上、上行在中线之下，平方根刻度 + 轻度平滑。 */
export const TrafficChart: React.FC<TrafficChartProps> = React.memo(({ data, height }) => {
  const uid = useId().replace(/:/g, "");
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const w = Math.round(el.clientWidth);
      if (w > 0) setWidth((prev) => (prev === w ? prev : w));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const h = Math.max(40, height);
  const g = useMemo(() => buildMirrorGeometry(data, width, h), [data, width, h]);
  const last = data.length - 1;
  const active = hover != null && data[hover] ? hover : null;
  const ax = active != null ? g.xs[active] : null;

  return (
    <div ref={wrapRef} className="relative h-full w-full select-none">
      <svg
        viewBox={`0 0 ${width} ${h}`}
        className="block w-full overflow-visible"
        style={{ height: h }}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (rect.width <= 0 || data.length < 2) return;
          setHover(nearestIndex(g.xs, ((e.clientX - rect.left) / rect.width) * width));
        }}
      >
        <defs>
          <linearGradient id={`dg-${uid}`} x1="0" y1="0" x2="0" y2={g.mid} gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={DOWN_COLOR} stopOpacity="0.3" />
            <stop offset="100%" stopColor={DOWN_COLOR} stopOpacity="0.02" />
          </linearGradient>
          <linearGradient id={`ug-${uid}`} x1="0" y1={g.mid} x2="0" y2={h} gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={UP_COLOR} stopOpacity="0.02" />
            <stop offset="100%" stopColor={UP_COLOR} stopOpacity="0.26" />
          </linearGradient>
        </defs>

        {g.downArea && <path d={g.downArea} fill={`url(#dg-${uid})`} />}
        {g.upArea && <path d={g.upArea} fill={`url(#ug-${uid})`} />}
        <line x1={0} x2={width} y1={g.mid} y2={g.mid} stroke="var(--chart-grid)" strokeWidth="1" />
        {g.downLine && <path d={g.downLine} fill="none" stroke={DOWN_COLOR} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />}
        {g.upLine && <path d={g.upLine} fill="none" stroke={UP_COLOR} strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round" opacity="0.9" />}

        {ax != null && active != null ? (
          <g>
            <line x1={ax} x2={ax} y1={0} y2={h} stroke="var(--chart-cursor)" strokeWidth="1" strokeDasharray="2 3" />
            <circle cx={ax} cy={g.down[active].y} r="3.4" fill="var(--chart-dot-fill)" stroke={DOWN_COLOR} strokeWidth="1.8" />
            <circle cx={ax} cy={g.up[active].y} r="3" fill="var(--chart-dot-fill)" stroke={UP_COLOR} strokeWidth="1.6" />
          </g>
        ) : (
          last > 0 && (
            <g>
              <circle cx={g.xs[last]} cy={g.down[last].y} r="5.5" fill={DOWN_COLOR} opacity="0.18" />
              <circle cx={g.xs[last]} cy={g.down[last].y} r="2.6" fill={DOWN_COLOR} />
              <circle cx={g.xs[last]} cy={g.up[last].y} r="2.2" fill={UP_COLOR} />
            </g>
          )
        )}
      </svg>

      {active != null && (
        <div className="liquid-tooltip pointer-events-none absolute right-1 top-0 flex items-center gap-3 rounded-[10px] px-2.5 py-1 font-mono-num text-[11px]">
          <span className="text-zinc-400">{clock(data[active].ts)}</span>
          <span className="flex items-center gap-1.5 text-zinc-100">
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: DOWN_COLOR }} />↓ {formatSpeedInline(data[active].down)}
          </span>
          <span className="flex items-center gap-1.5 text-zinc-100">
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: UP_COLOR }} />↑ {formatSpeedInline(data[active].up)}
          </span>
        </div>
      )}
    </div>
  );
});
