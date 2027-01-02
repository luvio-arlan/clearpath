import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { curveYAt, pathSegments, type ChartPoint } from "../../lib/chartPath";
import {
  axisValue,
  buildRuns,
  buildSeriesGeometry,
  clampLag,
  COARSE_STEPS,
  FINE_STEPS,
  flatWindow,
  glideDuration,
  glideHeights,
  medianInterval,
  nearestByTs,
  nextScale,
  reconcileAnchor,
  resolveAnchor,
  scaleRatio,
  shouldSnapEnd,
  smoothLag,
  stabilizeTarget,
  stepInspectIndex,
  tsAt,
  visibleSpan,
  windowPeak,
  type ChartScale,
  type SeriesValue,
} from "../../lib/timeSeries";
import { prefersReducedMotion, subscribeReducedMotion } from "../../lib/motion";
import { api, isTauriRuntime } from "../../lib/tauri";
import { trafficSurface } from "../../lib/nativeTraffic";
import type { TrafficLayer } from "../../types/traffic";

export interface ChartSeries<T> {
  id: string;
  label: string;
  /** 读屏用的完整名称；label 只有图形符号时必填。 */
  name?: string;
  color: string;
  value: (row: T) => SeriesValue;
  format?: (v: number) => string;
  width?: number;
  area?: boolean;
  opacity?: number;
  /** mirror 布局：above 在中线以上，below 在中线以下。 */
  side?: "above" | "below";
  /** 跨未观测样本画虚线。 */
  bridge?: boolean;
}

export interface ChartBand {
  from: number;
  to: number;
  fill: string;
  edge?: string;
}

interface TimeSeriesChartProps<T extends { ts: number }> {
  /** 图表的可访问名称。 */
  label: string;
  data: T[];
  series: ChartSeries<T>[];
  height: number;
  layout?: "overlay" | "mirror";
  scale?: ChartScale;
  floor?: number;
  fixedMax?: number;
  /** 设置后为实时滚动窗口；不设则静态铺满全部数据。 */
  spanMs?: number;
  /** 实时窗口未填满时从左侧起画、按固定时间刻度向右生长，填满后再滚动。 */
  grow?: boolean;
  nativeTraffic?: boolean;
  gapMs?: number;
  formatValue: (v: number) => string;
  formatTime?: (ts: number) => string;
  axis?: boolean;
  timeAxis?: boolean;
  bands?: ChartBand[];
  tooltip?: (row: T) => React.ReactNode;
}

type Group = "main" | "above" | "below";

const MIN_SPAN_MS = 3_000;
const FOLLOW_MS = 180;
const SCALE_MS = 260;
const PAD_X = 2;
const GUTTER = 44;
const AXIS_RATIOS = [1, 0.5] as const;

const clock = (ts: number) => new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const ease = (from: number, to: number, dt: number, tau: number) => from + (to - from) * (1 - Math.exp(-dt / tau));
const translate = (x: number, y = 0) => `translate3d(${x.toFixed(3)}px,${y.toFixed(3)}px,0)`;

interface Frame {
  top: number;
  base: number;
  mid: number;
  h: number;
}

function frameFor(h: number, mirror: boolean): Frame {
  if (mirror) {
    const mid = Math.round(4 + (h - 8) * 0.64);
    return { top: 4, base: h - 4, mid, h };
  }
  return { top: 7, base: h - 2, mid: h - 2, h };
}

function yFor(f: Frame, group: Group, max: number, scale: ChartScale) {
  if (group === "above") return (v: number) => f.mid - scaleRatio(v, max, scale) * (f.mid - f.top);
  if (group === "below") return (v: number) => f.mid + scaleRatio(v, max, scale) * (f.base - f.mid);
  return (v: number) => f.base - scaleRatio(v, max, scale) * (f.base - f.top);
}

/**
 * 提示框跟随光标平滑滑动：左端贴左、右端贴右，中间按比例过渡，
 * 永不越出图表（越界会撑出滚动条，挤压图表高度导致整张曲线上下跳动），也不再在中点左右翻转。
 */
function tooltipStyle(x: number, width: number): React.CSSProperties {
  const ratio = width > 0 ? Math.min(1, Math.max(0, x / width)) : 0;
  return { transform: `translate(${x.toFixed(1)}px, 0) translateX(${(-ratio * 100).toFixed(2)}%)` };
}

/** 检查锚点只记时间戳：样本裁剪后数组下标会漂移，时间戳不会。 */
interface Hover {
  ts: number;
  x: number;
  ys: Array<number | null>;
}

/**
 * 全站唯一曲线引擎：时间轴、单调三次曲线、断流断线、坐标轴留边不压线。
 * 曲线画在独立合成层上，匀速段交给 WebKit 平移；路径仅在新样本、刻度或尺寸变化时重建。
 */
function TimeSeriesChartInner<T extends { ts: number }>(props: TimeSeriesChartProps<T>) {
  const { label, data, series, height, layout = "overlay", scale = "linear", spanMs, bands, tooltip, formatValue, formatTime, timeAxis } = props;
  const mirror = layout === "mirror";
  const axis = props.axis ?? !mirror;
  const uid = useId().replace(/:/g, "");
  const wrapRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<SVGSVGElement>(null);
  const markerRail = useRef<HTMLDivElement>(null);
  const clipRef = useRef<HTMLDivElement>(null);
  const paths = useRef(new Map<string, SVGElement>());
  const [width, setWidth] = useState(320);
  const [hover, setHover] = useState<Hover | null>(null);
  const [axisMax, setAxisMax] = useState<number | null>(null);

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

  const h = Math.max(32, height);
  const f = frameFor(h, mirror);
  const plotW = Math.max(1, width - PAD_X * 2 - (axis ? GUTTER : 0));
  const padPx = Math.ceil(plotW * 0.1);
  const canvasW = spanMs ? Math.ceil(plotW * 1.26) + padPx : plotW + padPx * 2;
  const groups: readonly [Group, ...Group[]] = mirror ? ["above", "below"] : ["main"];
  const groupOf = (s: ChartSeries<T>): Group => (mirror ? (s.side ?? "above") : "main");

  const st = useRef({
    props,
    end: Number.NaN,
    view: Number.NaN,
    builtEnd: Number.NaN,
    origin: 0,
    px: 1,
    lag: 0,
    lagTarget: 0,
    lastFrame: 0,
    frozen: false,
    parked: false,
    dirty: true,
    snapNext: false,
    max: {} as Partial<Record<Group, number>>,
    target: {} as Partial<Record<Group, number>>,
    geo: new Map<string, ChartPoint[][]>(),
    raf: 0,
    kick: () => {},
    showWeb: () => {},
    settle: null as (() => void) | null,
  });
  st.current.props = props;

  const setPath = (key: string, attr: string, value: string) => {
    const el = paths.current.get(key);
    if (el && el.getAttribute(attr) !== value) el.setAttribute(attr, value);
  };
  const pathRef = (key: string) => (el: SVGElement | null) => {
    if (el) paths.current.set(key, el);
    else paths.current.delete(key);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: 动画循环只在画布几何变化时重建，数据与样式每帧经 st.current 读取最新值
  useLayoutEffect(() => {
    const s = st.current;
    let reduce = prefersReducedMotion();
    let scheduled: number | undefined;
    const interrupt = () => {
      s.settle?.();
      s.dirty = true;
      s.kick();
    };
    const pending = new Map<string, ReturnType<typeof buildSeriesGeometry>["svg"]>();
    const applySvg = (id: string, render: ReturnType<typeof buildSeriesGeometry>["svg"]) => {
      const { line, area, bridges } = render();
      setPath(`${id}:line`, "d", line);
      setPath(`${id}:area`, "d", area);
      setPath(`${id}:bridge`, "d", bridges);
    };
    // 原生滚动时只保留最新一组几何。交还指针或键盘检查前，再同步补画 SVG。
    const reveal = () => {
      for (const [id, render] of pending) applySvg(id, render);
      pending.clear();
      placeLayer(s.props.spanMs);
    };
    const native =
      props.nativeTraffic && mirror && isTauriRuntime() && wrapRef.current && clipRef.current && markerRail.current
        ? trafficSurface(wrapRef.current, clipRef.current, markerRail.current, api.paintTraffic, interrupt, reveal)
        : null;
    s.showWeb = () => native?.clear();
    const stopMotion = subscribeReducedMotion((value) => {
      reduce = value;
      native?.clear();
      s.snapNext = true;
      interrupt();
    });
    s.dirty = true;
    let previousShift = "";
    let previousClip: string | undefined;
    const builtScale: Partial<Record<Group, number>> = {};

    const spanFor = (d: T[]) => {
      const cur = s.props.spanMs;
      const full = s.end - tsAt(d, 0);
      if (cur && s.props.grow) return cur;
      return cur ? Math.min(cur, Math.max(MIN_SPAN_MS, full)) : Math.max(1_000, full);
    };

    const build = (span: number, recenter: boolean) => {
      const { data: d, series: list, gapMs, bands: bandList } = s.props;
      const px = plotW / span;
      const origin = recenter ? s.view - span - padPx / px : s.origin;
      const until = origin + canvasW / px;
      let i0 = 0;
      while (i0 < d.length - 1 && tsAt(d, i0 + 1) < origin) i0++;
      let i1 = d.length - 1;
      while (i1 > 0 && tsAt(d, i1 - 1) > until) i1--;
      const slice = i0 === 0 && i1 === d.length - 1 ? d : d.slice(i0, i1 + 1);
      const toX = (ts: number) => (ts - origin) * px;
      const gap = gapMs ?? Math.max(3_500, medianInterval(d) * 3.5);
      if (s.dirty) s.geo.clear();
      for (const ser of list) {
        const g = groupOf(ser);
        // 上下行独立缩放。只有刻度变化时，另一侧可继续使用上帧的路径与标记几何。
        if (!s.dirty && !recenter && builtScale[g] === s.max[g]) continue;
        const geo = buildSeriesGeometry(
          buildRuns(slice, ser.value, gap),
          toX,
          yFor(f, g, s.max[g] ?? 1, s.props.scale ?? "linear"),
          g === "main" ? f.base : f.mid,
          !!ser.area,
        );
        if (s.props.spanMs) s.geo.set(ser.id, geo.runs);
        if (native?.covered()) pending.set(ser.id, geo.svg);
        else applySvg(ser.id, geo.svg);
      }
      for (const g of groups) builtScale[g] = s.max[g];
      (bandList ?? []).forEach((b, i) => {
        const x0 = toX(b.from);
        const x1 = Math.max(x0 + 3, toX(b.to));
        setPath(`band:${i}`, "d", `M ${x0.toFixed(1)} ${f.top} H ${x1.toFixed(1)} V ${f.base} H ${x0.toFixed(1)} Z`);
        setPath(`edge:${i}`, "d", `M ${x0.toFixed(1)} ${f.base - 1} H ${x1.toFixed(1)}`);
      });
      s.origin = origin;
      s.px = px;
      if (recenter) s.builtEnd = s.view;
      s.dirty = false;
    };

    const placeDots = (cx: number, headX: number) => {
      for (const ser of s.props.series) {
        const g = paths.current.get(`${ser.id}:dot`);
        if (!g) continue;
        let y: number | null = null;
        for (const run of s.geo.get(ser.id) ?? []) {
          y = curveYAt(run, cx);
          if (y != null) break;
        }
        const opacity = y == null ? "0" : "1";
        if (g.style.opacity !== opacity) g.style.opacity = opacity;
        if (y != null) {
          const transform = translate(PAD_X + headX, y);
          if (g.style.transform !== transform) g.style.transform = transform;
        }
      }
    };

    const placeLayer = (live: number | undefined) => {
      if (native?.covered()) return;
      const headX = Math.max(0, plotW - (s.view - s.end) * s.px);
      const shift = plotW - (s.view - s.origin) * s.px + (plotW - headX);
      const transform = live ? translate(shift) : `translateX(${shift.toFixed(3)}px)`;
      if (layerRef.current && previousShift !== transform) {
        layerRef.current.style.transform = transform;
        previousShift = transform;
      }
      // 两层反向平移使生长阶段的轨迹保持静止，只露出已到达的样本。
      const clip = headX < plotW ? translate(headX - plotW) : "";
      if (clipRef.current && previousClip !== clip) {
        clipRef.current.style.transform = clip;
        previousClip = clip;
      }
      if (live) placeDots((s.end - s.origin) * s.px, headX);
    };

    // 预先用同一条曲线求标记位置。新样本、指针检查或可见性变化时按实际播放进度接回时间轴。
    const glide = (live: number, first: number, latest: number) => {
      const layer = layerRef.current;
      const clip = clipRef.current;
      const duration = glideDuration(s.end, latest, first, live);
      const rail = markerRail.current;
      if (!layer?.animate || !clip || !rail || duration < 100) return false;
      const growing = s.view > s.end;
      const cx = (s.end - s.origin) * s.px;
      const head = plotW - (s.view - s.end) * s.px;
      const dx = duration * s.px;
      const markers = [];
      const layers: TrafficLayer[] = [];
      const style = native && wrapRef.current ? getComputedStyle(wrapRef.current) : null;
      for (const ser of s.props.series) {
        const dot = paths.current.get(`${ser.id}:dot`);
        const heights = glideHeights(s.geo.get(ser.id) ?? [], cx, cx + dx, duration);
        if (!dot || !heights) return false;
        if (style) {
          const color = style.getPropertyValue(ser.side === "below" ? "--chart-up" : "--chart-down").trim();
          const runs = pathSegments(s.geo.get(ser.id) ?? []);
          if (runs && /^#[0-9a-f]{6}$/i.test(color)) {
            layers.push({
              color: Number.parseInt(color.slice(1), 16),
              runs,
              keys: heights.map(({ offset, y, controls }) => [offset, y, controls?.[0] ?? 0, controls?.[1] ?? 1]),
            });
          }
        }
        if (!heights.every(({ y }) => y === heights[0]?.y)) markers.push({ dot, heights });
      }
      if (
        layers.length === 2 &&
        native?.paint({ mid: f.mid, head, shift: head - cx, advance: growing ? dx : 0, scroll: growing ? 0 : dx, duration, lines: layers })
      ) {
        const start = performance.now();
        const timer = window.setTimeout(() => s.kick(), duration);
        s.settle = () => {
          window.clearTimeout(timer);
          s.end += Math.min(duration, performance.now() - start);
          if (!growing) s.view = s.end;
          s.settle = null;
          placeLayer(live);
        };
        return true;
      }
      native?.clear();
      const options = { duration, fill: "both" } as const;
      const motion = layer.animate({ transform: [previousShift, translate(plotW - cx - dx)] }, options);
      const reveal = growing ? clip.animate({ transform: [translate(head - plotW), translate(head + dx - plotW)] }, options) : null;
      // 生长时横向匀速，纵向单独使用各条曲线的缓动。
      const advance = growing ? rail.animate({ transform: [translate(0), translate(dx)] }, options) : null;
      const dots = markers.map(({ dot, heights }) => {
        const keyframes = heights.map(({ y, offset, controls }) => ({
          offset,
          transform: translate(PAD_X + head, y),
          easing: controls ? `cubic-bezier(0.33333333,${controls[0]},0.66666667,${controls[1]})` : "linear",
        }));
        return dot.animate(keyframes, options);
      });
      motion.onfinish = () => s.kick();
      s.settle = () => {
        const elapsed = Math.min(duration, Number(motion.currentTime ?? 0));
        s.end += elapsed;
        if (!growing) s.view = s.end;
        motion.onfinish = null;
        motion.cancel();
        reveal?.cancel();
        advance?.cancel();
        for (const dot of dots) dot.cancel();
        s.settle = null;
        placeLayer(live);
      };
      return true;
    };

    const clearCanvas = () => {
      native?.clear();
      for (const ser of s.props.series) {
        setPath(`${ser.id}:line`, "d", "");
        setPath(`${ser.id}:area`, "d", "");
        setPath(`${ser.id}:bridge`, "d", "");
        const g = paths.current.get(`${ser.id}:dot`);
        if (g) g.style.opacity = "0";
      }
      (s.props.bands ?? []).forEach((_, i) => {
        setPath(`band:${i}`, "d", "");
        setPath(`edge:${i}`, "d", "");
      });
      s.geo.clear();
      s.end = Number.NaN;
      s.view = Number.NaN;
      s.builtEnd = Number.NaN;
      s.lag = 0;
      s.lagTarget = 0;
      s.parked = false;
      s.dirty = false;
    };

    const stepLag = (d: T[], dt: number, live?: number) => {
      if (!live) return;
      if (s.dirty) {
        s.lagTarget = clampLag(medianInterval(d));
        if (!(s.lag > 0) || reduce) s.lag = s.lagTarget;
      }
      if (s.lagTarget > 0) s.lag = reduce ? s.lagTarget : smoothLag(s.lag, s.lagTarget, dt);
    };

    const needsRecenter = (span: number, latest: number) => {
      if (!Number.isFinite(s.builtEnd) || s.px !== plotW / span) return true;
      return (s.view - span - s.origin) * s.px < padPx * 0.25 || (Math.max(s.view, latest) - s.origin) * s.px > canvasW - padPx * 0.5;
    };

    // 长平台上平移没有可见变化。仅在新数据到达时判断，保留左侧一像素余量及所有尚未露出的样本。
    const canPark = (span: number, first: number) => {
      const { data, series, grow, spanMs, bands, gapMs } = s.props;
      if (!s.dirty || !spanMs || !grow || bands?.length || s.end < first + span) return false;
      const gap = gapMs ?? Math.max(3_500, medianInterval(data) * 3.5);
      return flatWindow(data, series, s.end - span - span / plotW, gap);
    };

    const frame = (t: number) => {
      s.raf = 0;
      s.settle?.();
      if (typeof document !== "undefined" && document.hidden) {
        s.snapNext = true;
        return;
      }
      const { data: d, series: list, spanMs: live, fixedMax, floor } = s.props;
      if (d.length < 2) {
        clearCanvas();
        return;
      }
      const first = tsAt(d, 0);
      const latest = tsAt(d, -1);
      const now = Date.now();
      const dt = s.lastFrame ? Math.min(1_000, Math.max(0, t - s.lastFrame)) : 16;
      s.lastFrame = t;
      stepLag(d, dt, live);
      const rawTarget = live && !reduce ? Math.min(now - s.lag, latest) : latest;
      const target = stabilizeTarget(s.end, rawTarget, s.lag, live, reduce);

      if (s.dirty) {
        const from = live ? latest - live - s.lag : first;
        for (const g of groups) {
          const peak = Math.max(0, ...list.filter((ser) => groupOf(ser) === g).map((ser) => windowPeak(d, from, ser.value)));
          s.target[g] = fixedMax ?? nextScale(peak, s.target[g] ?? null, floor ?? 1, mirror ? COARSE_STEPS : FINE_STEPS);
        }
        const top = s.target[groups[0]] ?? null;
        setAxisMax((prev) => (prev === top ? prev : top));
      }

      let moving = false;
      let rescale = false;
      if (!s.frozen) {
        if (s.parked || s.snapNext || shouldSnapEnd(s.end, target, s.lag, live, reduce)) {
          s.end = target;
          s.parked = false;
          s.snapNext = false;
        } else {
          s.end = ease(s.end, target, dt, FOLLOW_MS);
        }
        moving = !reduce && Boolean(live) && (Math.abs(target - s.end) > 0.5 || now - s.lag < latest || Math.abs(s.lagTarget - s.lag) >= 1);
        for (const g of groups) {
          const cur = s.max[g];
          const tgt = s.target[g] ?? 1;
          if (cur === tgt) continue;
          const next = cur == null || reduce || Math.abs(tgt - cur) / tgt < 0.004 ? tgt : ease(cur, tgt, dt, SCALE_MS);
          s.max[g] = next;
          rescale = true;
          if (next !== tgt) moving = true;
        }
      }
      if (!Number.isFinite(s.end)) return;

      const span = spanFor(d);
      if (moving && !rescale && canPark(span, first)) {
        s.end = target;
        s.parked = true;
        moving = false;
      }
      s.view = live && s.props.grow ? Math.max(s.end, first + span) : s.end;
      const recenter = needsRecenter(span, latest);
      if (s.dirty || rescale || recenter) build(span, recenter);
      placeLayer(live);
      if (moving && live && s.props.grow && !rescale && Math.abs(target - s.end) < 220 && Math.abs(s.lagTarget - s.lag) < 10 && glide(live, first, latest))
        return;
      native?.clear();
      if (moving) s.raf = requestAnimationFrame(frame);
    };

    s.kick = () => {
      if (s.raf || scheduled != null || (typeof document !== "undefined" && document.hidden)) return;
      if (!s.parked) s.lastFrame = 0;
      if (native?.active()) {
        scheduled = window.setTimeout(() => {
          scheduled = undefined;
          frame(performance.now());
        }, 0);
      } else s.raf = requestAnimationFrame(frame);
    };
    const onVisibility = () => {
      if (document.hidden) {
        window.clearTimeout(scheduled);
        scheduled = undefined;
        native?.clear();
        s.settle?.();
        cancelAnimationFrame(s.raf);
        s.raf = 0;
        s.snapNext = true;
      } else {
        s.dirty = true;
        s.snapNext = true;
        s.kick();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    frame(performance.now());
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearTimeout(scheduled);
      stopMotion();
      native?.dispose();
      s.showWeb = () => {};
      s.settle?.();
      cancelAnimationFrame(s.raf);
      s.raf = 0;
      s.kick = () => {};
    };
  }, [h, mirror, plotW, padPx, canvasW, props.nativeTraffic]);

  const seriesKey = series.map((x) => `${x.id}:${x.side ?? ""}`).join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: 这些值只用作重绘信号，循环内经 st.current 读取
  useEffect(() => {
    const s = st.current;
    s.dirty = true;
    s.kick();
  }, [data, bands, seriesKey, scale, props.fixedMax, props.floor, props.grow, spanMs]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 线条组合变化时清除冻结的悬停态
  useEffect(() => {
    const s = st.current;
    s.frozen = false;
    setHover(null);
    s.kick();
  }, [seriesKey]);

  /** 当前画面里已经露出的样本下标范围。 */
  const visibleRange = () => {
    const s = st.current;
    if (s.settle) {
      s.showWeb();
      s.settle();
      s.kick();
    }
    // 即使静止期间没有下一帧，悬停与键盘检查也使用已推进的真实时间轴。
    if (s.parked && !s.frozen) {
      s.end = Math.max(s.end, Math.min(Date.now() - s.lag, tsAt(data, -1)));
      s.view = s.end;
    }
    return Number.isFinite(s.view) ? visibleSpan(data, s.view - plotW / s.px, s.end + 1) : null;
  };

  const release = () => {
    const s = st.current;
    s.frozen = false;
    setHover(null);
    s.kick();
  };

  /** 对准某个样本并冻结滚动；样本不在画面内时返回 false。 */
  const inspect = (ts: number): boolean => {
    const s = st.current;
    const hit = resolveAnchor(data, ts);
    if (!hit || !Number.isFinite(s.view)) return false;
    const x = PAD_X + plotW - (s.view - ts) * s.px;
    if (x < PAD_X - 1 || x > PAD_X + plotW + 1 || ts > s.end + 1) return false;
    if (spanMs) {
      s.parked = false;
      s.frozen = true;
    }
    const ys = series.map((ser) => {
      const v = ser.value(hit.row);
      const g = groupOf(ser);
      return typeof v === "number" && Number.isFinite(v) ? yFor(f, g, s.max[g] ?? 1, scale)(v) : null;
    });
    setHover((prev) => (prev?.ts === ts && prev.x === x && prev.ys.every((y, i) => y === ys[i]) ? prev : { ts, x, ys }));
    return true;
  };

  const latestTs = useRef(Number.NaN);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在数据或画布尺寸变化时复核锚点，其余值取当次渲染的闭包
  useEffect(() => {
    const previous = latestTs.current;
    const latest = tsAt(data, -1);
    latestTs.current = latest;
    if (!hover) return;
    const kept = reconcileAnchor(data, hover.ts, previous);
    if (kept == null || (spanMs && kept < latest - spanMs)) {
      release();
      return;
    }
    // 等绘制循环先按新数据走完一帧，再重新量取锚点坐标。
    const raf = requestAnimationFrame(() => {
      if (!inspect(kept)) release();
    });
    return () => cancelAnimationFrame(raf);
  }, [data, plotW, h]);

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = st.current;
    const range = visibleRange();
    if (data.length < 2 || !range) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ts = s.view - (plotW - (e.clientX - rect.left - PAD_X)) / s.px;
    const target = data[Math.min(range[1], Math.max(range[0], nearestByTs(data, ts)))];
    if (!target || !inspect(target.ts)) release();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key === "Escape") {
      if (!hover) return;
      e.preventDefault();
      release();
      return;
    }
    const range = data.length > 1 ? visibleRange() : null;
    if (!range) return;
    let next: number;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const current = hover ? (resolveAnchor(data, hover.ts)?.index ?? -1) : -1;
      next = stepInspectIndex(current, e.key === "ArrowLeft" ? -1 : 1, range);
    } else if (e.key === "Home") next = range[0];
    else if (e.key === "End") next = range[1];
    else return;
    e.preventDefault();
    const target = data[next];
    if (target) inspect(target.ts);
  };

  const anchor = hover ? resolveAnchor(data, hover.ts) : null;
  const row = anchor?.row ?? null;
  const timeLabel = formatTime ?? clock;
  const last = Math.max(0, data.length - 1);
  const spoken = row ?? data[last];
  const valueText = spoken
    ? [
        timeLabel(spoken.ts),
        ...series.map((ser) => {
          const v = ser.value(spoken);
          return `${ser.name ?? ser.label} ${typeof v === "number" && Number.isFinite(v) ? (ser.format ?? formatValue)(v) : "无数据"}`;
        }),
      ].join("，")
    : "暂无数据";
  const plotRight = PAD_X + plotW;
  const gridYs = mirror ? [f.mid] : AXIS_RATIOS.map((r) => f.base - r * (f.base - f.top));

  return (
    <div className="w-full select-none">
      <div
        ref={wrapRef}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={anchor?.index ?? last}
        aria-valuetext={valueText}
        className="relative w-full rounded-[var(--radius-inner)]"
        style={{ height: h }}
        onPointerMove={onPointerMove}
        onPointerLeave={release}
        onKeyDown={onKeyDown}
        onBlur={release}
      >
        <svg aria-hidden="true" width={width} height={h} className="pointer-events-none absolute inset-0">
          {gridYs.map((y) => (
            <line key={y} x1={PAD_X} x2={plotRight} y1={y} y2={y} stroke="var(--chart-grid)" strokeDasharray={mirror ? undefined : "3 4"} />
          ))}
          {!mirror && <line x1={PAD_X} x2={plotRight} y1={f.base} y2={f.base} stroke="var(--chart-grid)" />}
        </svg>

        <div ref={clipRef} className="pointer-events-none absolute inset-y-0 overflow-hidden" style={{ left: PAD_X, width: plotW }}>
          <svg
            aria-hidden="true"
            ref={layerRef}
            width={canvasW}
            height={h}
            viewBox={`0 0 ${canvasW} ${h}`}
            className="absolute left-0 top-0 block"
            style={spanMs ? { willChange: "transform" } : undefined}
          >
            <defs>
              {series.map((ser) => {
                const below = groupOf(ser) === "below";
                return (
                  <linearGradient
                    key={ser.id}
                    id={`${uid}-${ser.id}`}
                    x1="0"
                    x2="0"
                    gradientUnits="userSpaceOnUse"
                    y1={below ? f.mid : f.top}
                    y2={below ? f.base : groupOf(ser) === "above" ? f.mid : f.base}
                  >
                    <stop offset="0%" stopColor={ser.color} stopOpacity={below ? 0.02 : 0.28} />
                    <stop offset="100%" stopColor={ser.color} stopOpacity={below ? 0.24 : 0.02} />
                  </linearGradient>
                );
              })}
            </defs>
            {(bands ?? []).map((b, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: 按位置渲染（时间槽、日志行、可重复的输入），位置就是身份
              <g key={i}>
                <path ref={pathRef(`band:${i}`)} fill={b.fill} />
                {b.edge && <path ref={pathRef(`edge:${i}`)} fill="none" stroke={b.edge} strokeWidth="2.5" />}
              </g>
            ))}
            {series.map((ser) => ser.area && <path key={`${ser.id}-a`} ref={pathRef(`${ser.id}:area`)} fill={`url(#${uid}-${ser.id})`} />)}
            {series.map(
              (ser) =>
                ser.bridge && (
                  <path
                    key={`${ser.id}-b`}
                    ref={pathRef(`${ser.id}:bridge`)}
                    fill="none"
                    stroke={ser.color}
                    strokeWidth="1.4"
                    strokeDasharray="3 4"
                    opacity="0.45"
                  />
                ),
            )}
            {series.map((ser) => (
              <path
                key={`${ser.id}-l`}
                ref={pathRef(`${ser.id}:line`)}
                fill="none"
                stroke={ser.color}
                strokeWidth={ser.width ?? 1.6}
                strokeLinejoin="round"
                strokeLinecap="round"
                opacity={ser.opacity ?? 1}
              />
            ))}
          </svg>
        </div>

        {spanMs && (
          <div ref={markerRail} className="pointer-events-none absolute left-0 top-0" aria-hidden="true">
            {series.map((ser, i) => (
              <svg
                aria-hidden="true"
                width="12"
                height="12"
                viewBox="-6 -6 12 12"
                className="pointer-events-none absolute"
                key={ser.id}
                ref={pathRef(`${ser.id}:dot`)}
                style={{ left: -6, top: -6, opacity: 0 }}
              >
                {i === 0 && <circle r="5.5" fill={ser.color} opacity="0.18" />}
                <circle r={i === 0 ? 2.6 : 2.2} fill={ser.color} />
              </svg>
            ))}
          </div>
        )}
        <svg aria-hidden="true" width={width} height={h} className="pointer-events-none absolute inset-0 overflow-visible">
          {row && hover && (
            <g>
              <line
                x1={0}
                x2={0}
                y1={f.top}
                y2={f.base}
                stroke="var(--chart-cursor)"
                strokeWidth="1"
                strokeDasharray="2 3"
                className="chart-hover-glide"
                style={{ transform: `translate(${hover.x}px, 0)` }}
              />
              {hover.ys.map((y, i) => {
                const ser = series[i];
                return y == null || !ser ? null : (
                  <circle
                    key={ser.id}
                    r="3.2"
                    fill="var(--chart-dot-fill)"
                    stroke={ser.color}
                    strokeWidth="1.8"
                    className="chart-hover-glide"
                    style={{ transform: `translate(${hover.x}px, ${y}px)` }}
                  />
                );
              })}
            </g>
          )}
        </svg>

        {axis && axisMax != null && (
          <div className="pointer-events-none absolute inset-y-0 right-0 font-mono-num text-[11px] text-[var(--chart-axis)]" style={{ width: GUTTER }}>
            {AXIS_RATIOS.map((r) => (
              <span key={r} className="absolute right-0 -translate-y-1/2 whitespace-nowrap" style={{ top: f.base - r * (f.base - f.top) }}>
                {formatValue(axisValue(r, axisMax, scale))}
              </span>
            ))}
          </div>
        )}

        {row && hover && (
          <div
            className="liquid-tooltip chart-hover-glide pointer-events-none absolute top-0 left-0 z-10 flex items-center gap-2.5 whitespace-nowrap rounded-[10px] px-2.5 py-1 font-mono-num text-[11px]"
            style={tooltipStyle(hover.x, width)}
          >
            <span className="text-zinc-400">{timeLabel(row.ts)}</span>
            {tooltip
              ? tooltip(row)
              : series.map((ser) => {
                  const v = ser.value(row);
                  return (
                    <span key={ser.id} className="flex items-center gap-1.5 text-zinc-100">
                      <span className="h-1.5 w-1.5 rounded-full" style={{ background: ser.color }} />
                      {ser.label} {typeof v === "number" && Number.isFinite(v) ? (ser.format ?? formatValue)(v) : "--"}
                    </span>
                  );
                })}
          </div>
        )}
      </div>

      {timeAxis && !spanMs && data.length > 1 && (
        <div
          className="mt-1 flex items-center justify-between font-mono-num text-[11px] text-zinc-500"
          style={{ paddingLeft: PAD_X, paddingRight: PAD_X + (axis ? GUTTER : 0) }}
        >
          <span>{timeLabel(tsAt(data, 0))}</span>
          {data.length > 2 && <span>{timeLabel(Math.round((tsAt(data, 0) + tsAt(data, -1)) / 2))}</span>}
          <span>{timeLabel(tsAt(data, -1))}</span>
        </div>
      )}
    </div>
  );
}

export const TimeSeriesChart = React.memo(TimeSeriesChartInner) as typeof TimeSeriesChartInner;
