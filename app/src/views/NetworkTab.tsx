import React, { useEffect, useMemo, useState } from "react";
import { Activity, CheckCircle2, XCircle, Zap } from "lucide-react";
import type { AiProbeResult, CarrierQualitySnapshot, HistoryBucket, NodeConfig, TelemetrySnapshot } from "../types/telemetry";
import { describeRttMethod } from "../lib/format";
import { TimeSeriesChart, type ChartSeries } from "../components/charts/TimeSeriesChart";
import { SegmentedControl } from "../components/ui/Controls";
import { binPairs, type PairPoint } from "../lib/timeSeries";
import { CarrierQualityCard } from "../components/CarrierQualityCard";
import { StabilityMonitorCard } from "../components/StabilityMonitorCard";
import { useVisibleInterval } from "../hooks/useVisibleInterval";

interface NetworkTabProps {
  node: NodeConfig;
  snapshot: TelemetrySnapshot | null;
  history24h: HistoryBucket[];
  aiProbes: AiProbeResult[];
  carrierQuality: CarrierQualitySnapshot | null;
  isProbing: boolean;
  isProbingCarriers: boolean;
  onRunProbe: () => void;
  onProbeCarriers: () => void;
  onLoadHistory24h: () => void;
}

function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const formatMs = (v: number): string => `${Math.round(v)} ms`;

const BIN_24H_MS = 10 * 60_000;
const RANGE_OPTIONS = [
  { id: "2m", label: "实时 2m" },
  { id: "24h", label: "24h 趋势" },
] as const;
const RTT_LIVE: ChartSeries<PairPoint>[] = [{ id: "rtt", label: "RTT", color: "#38bdf8", value: (p) => p.a, area: true, width: 1.8 }];
const RTT_24H: ChartSeries<PairPoint>[] = [
  { id: "avg", label: "均值", color: "#38bdf8", value: (p) => p.a, area: true, width: 1.8 },
  { id: "p95", label: "P95", color: "#f59e0b", value: (p) => p.b, width: 1.3, opacity: 0.8 },
];

export const NetworkTab: React.FC<NetworkTabProps> = React.memo(
  ({ node, snapshot, history24h, aiProbes, carrierQuality, isProbing, isProbingCarriers, onRunProbe, onProbeCarriers, onLoadHistory24h }) => {
    const [windowRange, setWindowRange] = useState<"2m" | "24h">("2m");

    // biome-ignore lint/correctness/useExhaustiveDependencies: 切换节点时重新加载 24 小时历史
    useEffect(() => {
      if (windowRange === "24h") onLoadHistory24h();
    }, [windowRange, node.id, onLoadHistory24h]);
    useVisibleInterval(onLoadHistory24h, windowRange === "24h" ? 30_000 : null);

    const rttSeries = useMemo<PairPoint[]>(() => {
      if (windowRange === "24h") {
        const rows = history24h.map((b) => ({
          ts: b.ts,
          a: b.samples > 0 && b.avgRttMs != null && Number.isFinite(b.avgRttMs) ? b.avgRttMs : null,
          b: b.samples > 0 && b.p95RttMs != null && Number.isFinite(b.p95RttMs) ? b.p95RttMs : null,
        }));
        return binPairs(rows, BIN_24H_MS);
      }
      return (snapshot?.history ?? []).map((pt) => ({
        ts: pt.ts,
        a: pt.rttMs != null && Number.isFinite(pt.rttMs) ? pt.rttMs : null,
        b: null,
      }));
    }, [windowRange, history24h, snapshot?.history]);
    const rttChart = windowRange === "24h" ? RTT_24H : RTT_LIVE;

    const stats = useMemo(() => {
      if (windowRange === "24h") {
        let min = Infinity;
        let peak = 0;
        let rttSum = 0;
        let rttSamples = 0;
        let lossSum = 0;
        let lossSamples = 0;
        for (const { samples, avgRttMs, p95RttMs, lossPct } of history24h) {
          if (!Number.isFinite(samples) || samples <= 0) continue;
          if (avgRttMs != null && Number.isFinite(avgRttMs) && avgRttMs > 0) {
            min = Math.min(min, avgRttMs);
            rttSum += avgRttMs * samples;
            rttSamples += samples;
          }
          if (p95RttMs != null && Number.isFinite(p95RttMs)) peak = Math.max(peak, p95RttMs);
          if (Number.isFinite(lossPct)) {
            lossSum += lossPct * samples;
            lossSamples += samples;
          }
        }
        return {
          min: rttSamples ? min : null,
          avg: rttSamples ? Math.round(rttSum / rttSamples) : null,
          peak: peak || null,
          loss: lossSamples ? Math.round((10 * lossSum) / lossSamples) / 10 : 0,
        };
      }
      const valid = (snapshot?.history ?? []).map((p) => p.rttMs).filter((v): v is number => v != null && v > 0);
      return {
        min: valid.length ? Math.min(...valid) : null,
        avg: valid.length ? Math.round(valid.reduce((a, b) => a + b, 0) / valid.length) : null,
        peak: valid.length ? Math.max(...valid) : null,
        loss: snapshot?.packetLossPct ?? 0,
      };
    }, [windowRange, history24h, snapshot?.history, snapshot?.packetLossPct]);

    return (
      <div className="space-y-4">
        <StabilityMonitorCard node={node} snapshot={snapshot} />

        <div className="glass-card rounded-2xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100" title={describeRttMethod(snapshot?.rttMethod).detail}>
                <Activity className="h-4 w-4 text-emerald-400" />
                {describeRttMethod(snapshot?.rttMethod).label}延迟
              </div>
              <span className="font-mono-num text-[11px] text-zinc-500">
                {node.host}:{node.vlessPort}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-4 font-mono-num text-[12px]">
                <span className="text-zinc-400">
                  最小 <strong className="text-emerald-300">{stats.min != null ? `${Math.round(stats.min)}ms` : "--"}</strong>
                </span>
                <span className="text-zinc-400">
                  均值 <strong className="text-zinc-100">{stats.avg != null ? `${stats.avg}ms` : "--"}</strong>
                </span>
                <span className="text-zinc-400">
                  {windowRange === "24h" ? "P95 峰" : "峰值"}{" "}
                  <strong className="text-amber-300">{stats.peak != null ? `${Math.round(stats.peak)}ms` : "--"}</strong>
                </span>
                <span className="text-zinc-400">
                  丢包 <strong className="text-zinc-100">{stats.loss}%</strong>
                </span>
              </div>

              <SegmentedControl label="延迟时间窗" size="sm" value={windowRange} options={RANGE_OPTIONS} onChange={setWindowRange} />
            </div>
          </div>

          <div className="mt-4">
            {rttSeries.filter((p) => p.a != null).length > 1 ? (
              <TimeSeriesChart
                label="链路延迟曲线"
                data={rttSeries}
                series={rttChart}
                height={150}
                floor={50}
                spanMs={windowRange === "2m" ? 120_000 : undefined}
                formatValue={formatMs}
                formatTime={windowRange === "24h" ? formatClock : undefined}
                timeAxis={windowRange === "24h"}
              />
            ) : (
              <div className="flex h-[150px] items-center justify-center text-[12px] text-zinc-500">正在累积延迟样本…</div>
            )}
          </div>
        </div>

        <CarrierQualityCard activeNodeId={node.id} quality={carrierQuality} isProbing={isProbingCarriers} onProbe={onProbeCarriers} />

        <div className="glass-card rounded-2xl p-5">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-[13px] font-semibold text-zinc-100">AI 服务连通性</h3>
            <button
              type="button"
              onClick={onRunProbe}
              disabled={isProbing}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500/15 px-3.5 py-1.5 text-[12px] font-medium text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
            >
              <Zap className={`h-3.5 w-3.5 ${isProbing ? "animate-pulse" : ""}`} />
              {isProbing ? "测速中..." : "开始测速"}
            </button>
          </div>

          {aiProbes.length === 0 ? (
            <div className="rounded-xl border border-dashed border-hairline bg-well px-4 py-8 text-center">
              <p className="text-[12px] text-zinc-400">点击右上角「开始测速」检测延迟</p>
            </div>
          ) : (
            <div className="space-y-2">
              {aiProbes.map((item) => (
                <div key={item.host} className="flex items-center justify-between rounded-xl border border-hairline bg-well px-3.5 py-2.5">
                  <div className="flex items-center gap-2.5">
                    {item.ok ? <CheckCircle2 className="h-4 w-4 text-emerald-400" /> : <XCircle className="h-4 w-4 text-rose-400" />}
                    <div>
                      <div className="text-[12.5px] font-medium text-zinc-100">{item.name}</div>
                      <div className="font-mono-num text-[11px] text-zinc-500">{item.host}</div>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 font-mono-num text-[12px]">
                    {item.statusCode && (
                      <span
                        title={`HTTP ${item.statusCode}：服务器已应答（API 端点对匿名请求返回 401/404 属正常）`}
                        className={`shrink-0 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] ${
                          item.ok ? "bg-emerald-500/12 text-emerald-300" : "bg-fill text-zinc-300"
                        }`}
                      >
                        {item.ok ? "可达" : `HTTP ${item.statusCode}`}
                      </span>
                    )}
                    {item.ok && item.coldLatencyMs != null && item.latencyMs != null && item.coldLatencyMs > item.latencyMs + 15 && (
                      <span className="text-[11px] text-zinc-500" title="冷连接：首次 DNS+TCP+TLS+H2 握手；右侧为连接复用后的最小值">
                        首连 {Math.round(item.coldLatencyMs)}ms
                      </span>
                    )}
                    <span className={!item.ok ? "text-rose-300" : (item.latencyMs ?? 999) < 350 ? "text-emerald-300" : "text-amber-300"}>
                      {item.latencyMs != null ? `${Math.round(item.latencyMs)} ms` : item.error || "超时"}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  },
);
