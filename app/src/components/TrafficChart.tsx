import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { curveYAt } from "../lib/chartPath";
import { buildTrafficPaths, nearestByTs, nextScale, scaleRatio, trafficLayout, windowPeak, type TrafficPaths, type TrafficPoint } from "../lib/trafficChart";
import { formatSpeedInline } from "../lib/format";

export const DOWN_COLOR = "#10b981";
export const UP_COLOR = "#38bdf8";

const SPAN_MS = 60_000;
/** 数据不足一屏时时间窗随数据增长，曲线从左缘铺满，攒满 SPAN_MS 后转为平移滚动。 */
const MIN_SPAN_MS = 3_000;
/** 渲染比数据晚两个采样周期：可见段的贝塞尔控制点都已确定，新样本到达时曲线不抖。 */
const LAG_MS = 2_000;
const FOLLOW_MS = 180;
const SCALE_MS = 260;
const PAD_X = 2;

interface TrafficChartProps {
  data: TrafficPoint[];
  height: number;
}

interface Hover {
  ts: number;
  x: number;
  down: number;
  up: number;
  downY: number;
  upY: number;
}

const clock = (ts: number) => new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

const ease = (from: number, to: number, dt: number, tau: number) => from + (to - from) * (1 - Math.exp(-dt / tau));

/**
 * 镜像流量图：下行在中线之上、上行在中线之下。
 * 曲线画在独立合成层上，rAF 只改 translate3d；路径仅在新样本或刻度变化时重建。
 */
export const TrafficChart: React.FC<TrafficChartProps> = React.memo(({ data, height }) => {
  const uid = useId().replace(/:/g, "");
  const wrapRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<SVGSVGElement>(null);
  const downAreaRef = useRef<SVGPathElement>(null);
  const upAreaRef = useRef<SVGPathElement>(null);
  const downLineRef = useRef<SVGPathElement>(null);
  const upLineRef = useRef<SVGPathElement>(null);
  const downDotRef = useRef<SVGGElement>(null);
  const upDotRef = useRef<SVGGElement>(null);
  const [width, setWidth] = useState(320);
  const [hover, setHover] = useState<Hover | null>(null);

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
  const layout = useMemo(() => trafficLayout(h), [h]);
  const plotW = Math.max(1, width - PAD_X * 2);
  const padPx = Math.ceil(plotW * 0.1);
  const canvasW = Math.ceil(plotW * 1.6) + padPx;

  const st = useRef({
    data,
    end: Number.NaN,
    builtEnd: Number.NaN,
    origin: 0,
    px: plotW / SPAN_MS,
    lastFrame: 0,
    frozen: false,
    dirty: true,
    downMax: Number.NaN,
    upMax: Number.NaN,
    downTarget: 0,
    upTarget: 0,
    paths: null as TrafficPaths | null,
    raf: 0,
    kick: () => {},
  });

  useLayoutEffect(() => {
    const s = st.current;
    const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    s.dirty = true;

    const build = (span: number) => {
      const d = s.data;
      const px = plotW / span;
      const origin = s.end - span - padPx / px;
      const until = s.end + (canvasW - padPx - plotW) / px;
      let i0 = 0;
      while (i0 < d.length - 1 && d[i0 + 1].ts < origin) i0++;
      let i1 = d.length - 1;
      while (i1 > 0 && d[i1 - 1].ts > until) i1--;
      const paths = buildTrafficPaths(d.slice(i0, i1 + 1), (ts) => (ts - origin) * px, layout, s.downMax, s.upMax);
      downAreaRef.current?.setAttribute("d", paths.downArea);
      upAreaRef.current?.setAttribute("d", paths.upArea);
      downLineRef.current?.setAttribute("d", paths.downLine);
      upLineRef.current?.setAttribute("d", paths.upLine);
      s.paths = paths;
      s.origin = origin;
      s.px = px;
      s.builtEnd = s.end;
      s.dirty = false;
    };

    const placeDot = (g: SVGGElement | null, y: number | null) => {
      if (!g) return;
      g.style.opacity = y == null ? "0" : "1";
      if (y != null) g.setAttribute("transform", `translate(${(PAD_X + plotW).toFixed(2)} ${y.toFixed(2)})`);
    };

    const frame = (t: number) => {
      s.raf = 0;
      const d = s.data;
      if (d.length < 2) return;
      const latest = d[d.length - 1].ts;
      const now = Date.now();
      const target = reduce ? latest : Math.min(now - LAG_MS, latest);
      const dt = s.lastFrame ? Math.min(64, Math.max(0, t - s.lastFrame)) : 16;
      s.lastFrame = t;

      if (s.dirty) {
        const from = latest - SPAN_MS - LAG_MS;
        s.downTarget = nextScale(windowPeak(d, from, "down"), s.downTarget || null);
        s.upTarget = nextScale(windowPeak(d, from, "up"), s.upTarget || null);
      }

      let moving = false;
      let rescale = false;
      if (!s.frozen) {
        if (!Number.isFinite(s.end) || reduce || Math.abs(target - s.end) > SPAN_MS) s.end = target;
        else s.end = ease(s.end, target, dt, FOLLOW_MS);
        moving = target - s.end > 0.5 || now - LAG_MS < latest;
        for (const [key, tgt] of [["downMax", s.downTarget], ["upMax", s.upTarget]] as const) {
          const cur = s[key];
          if (cur === tgt) continue;
          const next = !Number.isFinite(cur) || reduce || Math.abs(tgt - cur) / tgt < 0.004 ? tgt : ease(cur, tgt, dt, SCALE_MS);
          s[key] = next;
          rescale = true;
          if (next !== tgt) moving = true;
        }
      }
      if (!Number.isFinite(s.end)) return;

      const span = Math.min(SPAN_MS, Math.max(MIN_SPAN_MS, s.end - d[0].ts));
      const stale = !s.paths || Math.abs(s.end - s.builtEnd) * s.px > padPx / 2;
      if (s.dirty || rescale || stale || s.px !== plotW / span) build(span);
      const shift = plotW - (s.end - s.origin) * s.px;
      if (layerRef.current) layerRef.current.style.transform = `translate3d(${shift.toFixed(3)}px,0,0)`;
      const cx = (s.end - s.origin) * s.px;
      placeDot(downDotRef.current, s.paths ? curveYAt(s.paths.down, cx) : null);
      placeDot(upDotRef.current, s.paths ? curveYAt(s.paths.up, cx) : null);

      if (moving) s.raf = requestAnimationFrame(frame);
    };

    s.kick = () => {
      if (s.raf) return;
      s.lastFrame = 0;
      s.raf = requestAnimationFrame(frame);
    };
    frame(performance.now());
    return () => {
      cancelAnimationFrame(s.raf);
      s.raf = 0;
      s.kick = () => {};
    };
  }, [layout, plotW, padPx, canvasW]);

  useEffect(() => {
    const s = st.current;
    s.data = data;
    s.dirty = true;
    s.kick();
  }, [data]);

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = st.current;
    const d = s.data;
    if (d.length < 2 || !Number.isFinite(s.end)) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ts = s.end - (plotW - (e.clientX - rect.left - PAD_X)) / s.px;
    const p = d[nearestByTs(d, ts)];
    const x = PAD_X + plotW - (s.end - p.ts) * s.px;
    if (x < PAD_X - 1 || x > PAD_X + plotW + 1) {
      setHover(null);
      return;
    }
    s.frozen = true;
    setHover((prev) =>
      prev?.ts === p.ts
        ? prev
        : {
            ts: p.ts,
            x,
            down: p.down,
            up: p.up,
            downY: layout.mid - scaleRatio(p.down, s.downMax) * layout.downH,
            upY: layout.mid + scaleRatio(p.up, s.upMax) * layout.upH,
          }
    );
  };

  const onPointerLeave = () => {
    const s = st.current;
    s.frozen = false;
    setHover(null);
    s.kick();
  };

  return (
    <div
      ref={wrapRef}
      className="relative w-full select-none"
      style={{ height: h }}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
    >
      <div className="pointer-events-none absolute inset-y-0 overflow-hidden" style={{ left: PAD_X, right: PAD_X }}>
        <div className="absolute inset-x-0 h-px" style={{ top: layout.mid, background: "var(--chart-grid)" }} />
        <svg
          ref={layerRef}
          width={canvasW}
          height={h}
          viewBox={`0 0 ${canvasW} ${h}`}
          className="absolute left-0 top-0 block"
          style={{ willChange: "transform" }}
        >
          <defs>
            <linearGradient id={`dg-${uid}`} x1="0" y1="0" x2="0" y2={layout.mid} gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor={DOWN_COLOR} stopOpacity="0.3" />
              <stop offset="100%" stopColor={DOWN_COLOR} stopOpacity="0.02" />
            </linearGradient>
            <linearGradient id={`ug-${uid}`} x1="0" y1={layout.mid} x2="0" y2={h} gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor={UP_COLOR} stopOpacity="0.02" />
              <stop offset="100%" stopColor={UP_COLOR} stopOpacity="0.26" />
            </linearGradient>
          </defs>
          <path ref={downAreaRef} fill={`url(#dg-${uid})`} />
          <path ref={upAreaRef} fill={`url(#ug-${uid})`} />
          <path ref={downLineRef} fill="none" stroke={DOWN_COLOR} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
          <path ref={upLineRef} fill="none" stroke={UP_COLOR} strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round" opacity="0.9" />
        </svg>
      </div>

      <svg width={width} height={h} className="pointer-events-none absolute inset-0 overflow-visible">
        <g ref={downDotRef} style={{ opacity: 0 }}>
          <circle r="5.5" fill={DOWN_COLOR} opacity="0.18" />
          <circle r="2.6" fill={DOWN_COLOR} />
        </g>
        <g ref={upDotRef} style={{ opacity: 0 }}>
          <circle r="2.2" fill={UP_COLOR} />
        </g>
        {hover && (
          <g>
            <line x1={hover.x} x2={hover.x} y1={0} y2={h} stroke="var(--chart-cursor)" strokeWidth="1" strokeDasharray="2 3" />
            <circle cx={hover.x} cy={hover.downY} r="3.4" fill="var(--chart-dot-fill)" stroke={DOWN_COLOR} strokeWidth="1.8" />
            <circle cx={hover.x} cy={hover.upY} r="3" fill="var(--chart-dot-fill)" stroke={UP_COLOR} strokeWidth="1.6" />
          </g>
        )}
      </svg>

      {hover && (
        <div
          className="liquid-tooltip pointer-events-none absolute top-0 flex items-center gap-3 whitespace-nowrap rounded-[10px] px-2.5 py-1 font-mono-num text-[11px]"
          style={hover.x > width / 2 ? { right: width - hover.x + 8 } : { left: hover.x + 8 }}
        >
          <span className="text-zinc-400">{clock(hover.ts)}</span>
          <span className="flex items-center gap-1.5 text-zinc-100">
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: DOWN_COLOR }} />↓ {formatSpeedInline(hover.down)}
          </span>
          <span className="flex items-center gap-1.5 text-zinc-100">
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: UP_COLOR }} />↑ {formatSpeedInline(hover.up)}
          </span>
        </div>
      )}
    </div>
  );
});
