import type React from "react";
import { TimeSeriesChart, type ChartSeries } from "./TimeSeriesChart";
import { formatSpeedInline } from "../../lib/format";
import { MIN_SCALE_BPS, type ChartTrafficPoint } from "../../lib/trafficChart";

export const DOWN_COLOR = "var(--chart-down)";
export const UP_COLOR = "var(--chart-up)";

const SERIES: ChartSeries<ChartTrafficPoint>[] = [
  { id: "down", label: "↓", name: "下载", color: DOWN_COLOR, value: (p) => p.down, area: true, width: 1.6, side: "above" },
  { id: "up", label: "↑", name: "上传", color: UP_COLOR, value: (p) => p.up, area: true, width: 1.3, opacity: 0.9, side: "below" },
];

/** 镜像吞吐图（下行在中线之上、上行在中线之下）：代理页、节点总览、托盘 HUD 共用。 */
export const TrafficChart: React.FC<{ data: ChartTrafficPoint[]; height: number; spanMs?: number; grow?: boolean; nativeTraffic?: boolean }> = ({
  data,
  height,
  spanMs = 60_000,
  grow = true,
  nativeTraffic = false,
}) => (
  <TimeSeriesChart
    label="流量曲线"
    data={data}
    series={SERIES}
    height={height}
    layout="mirror"
    scale="sqrt"
    floor={MIN_SCALE_BPS}
    spanMs={spanMs}
    grow={grow}
    nativeTraffic={nativeTraffic}
    formatValue={formatSpeedInline}
  />
);
