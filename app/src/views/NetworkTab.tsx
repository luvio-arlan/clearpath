import React, { useEffect, useMemo, useState } from "react";
import { Activity, CheckCircle2, XCircle, Zap } from "lucide-react";
import type {
  AiProbeResult,
  CarrierQualitySnapshot,
  HistoryBucket,
  NodeConfig,
  TelemetrySnapshot,
} from "../types/telemetry";
import { describeRttMethod } from "../lib/format";
import { SparklineChart } from "../components/SparklineChart";
import { CarrierQualityCard } from "../components/CarrierQualityCard";
import { StabilityMonitorCard } from "../components/StabilityMonitorCard";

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

export const NetworkTab: React.FC<NetworkTabProps> = React.memo(({
  node,
  snapshot,
  history24h,
  aiProbes,
  carrierQuality,
  isProbing,
  isProbingCarriers,
  onRunProbe,
  onProbeCarriers,
  onLoadHistory24h,
}) => {
  const [windowRange, setWindowRange] = useState<"2m" | "24h">("2m");

  useEffect(() => {
    if (windowRange !== "24h") return;
    onLoadHistory24h();
    const timer = window.setInterval(onLoadHistory24h, 30_000);
    return () => window.clearInterval(timer);
  }, [windowRange, node.id, onLoadHistory24h]);

  // Timeouts are dropped rather than plotted as 0ms (which would read as "excellent latency");
  // they are surfaced through the loss statistic instead.
  const rttSeries = useMemo(() => {
    if (windowRange === "24h") {
      return history24h.flatMap((b) =>
        b.samples > 0 && b.avgRttMs != null && Number.isFinite(b.avgRttMs)
          ? [{ ts: b.ts, primary: b.avgRttMs, secondary: b.p95RttMs ?? undefined }]
          : []
      );
    }
    return (snapshot?.history ?? []).flatMap((pt) =>
      pt.rttMs != null && Number.isFinite(pt.rttMs) ? [{ ts: pt.ts, primary: pt.rttMs }] : []
    );
  }, [windowRange, history24h, snapshot?.history]);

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
        loss: lossSamples ? Math.round(10 * lossSum / lossSamples) / 10 : 0,
      };
    }
    const valid = (snapshot?.history ?? [])
      .map((p) => p.rttMs)
      .filter((v): v is number => v != null && v > 0);
    return {
      min: valid.length ? Math.min(...valid) : null,
      avg: valid.length ? Math.round(valid.reduce((a, b) => a + b, 0) / valid.length) : null,
      peak: valid.length ? Math.max(...valid) : null,
      loss: snapshot?.packetLossPct ?? 0,
    };
  }, [windowRange, history24h, snapshot?.history, snapshot?.packetLossPct]);

  return (
    <div className="space-y-4">
      {/* Node Stability Overview, Status Bar, History Curve & Incident Log */}
      <StabilityMonitorCard node={node} snapshot={snapshot} />

      {/* RTT Timeline */}
      <div className="glass-card rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100"
              title={describeRttMethod(snapshot?.rttMethod).detail}
            >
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

            <div className="flex items-center gap-0.5 rounded-xl border border-white/8 bg-black/35 p-0.5 text-[11px]">
              <button
                onClick={() => setWindowRange("2m")}
                className={`rounded-lg px-2 py-0.5 font-medium transition ${
                  windowRange === "2m"
                    ? "bg-white/12 text-zinc-100"
                    : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                实时 2m
              </button>
              <button
                onClick={() => setWindowRange("24h")}
                className={`rounded-lg px-2 py-0.5 font-medium transition ${
                  windowRange === "24h"
                    ? "bg-white/12 text-zinc-100"
                    : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                24h 趋势
              </button>
            </div>
          </div>
        </div>

        <div className="mt-4">
          <SparklineChart
            data={rttSeries}
            height={150}
            primaryColor="#38bdf8"
            secondaryColor="#f59e0b"
            primaryLabel={windowRange === "24h" ? "均值" : "RTT"}
            secondaryLabel="P95"
            formatValue={formatMs}
            formatTime={windowRange === "24h" ? formatClock : undefined}
          />
        </div>
      </div>

      {/* 3-Carrier Return Latency & Loss Matrix */}
      <CarrierQualityCard
        activeNodeId={node.id}
        quality={carrierQuality}
        isProbing={isProbingCarriers}
        onProbe={onProbeCarriers}
      />

      {/* AI Endpoint Matrix */}
      <div className="glass-card rounded-2xl p-5">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-[13px] font-semibold text-zinc-100">AI 服务连通性</h3>
          <button
            onClick={onRunProbe}
            disabled={isProbing}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500/15 px-3.5 py-1.5 text-[12px] font-medium text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
          >
            <Zap className={`h-3.5 w-3.5 ${isProbing ? "animate-pulse" : ""}`} />
            {isProbing ? "测速中..." : "开始测速"}
          </button>
        </div>

        {aiProbes.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/10 bg-black/25 px-4 py-8 text-center">
            <p className="text-[12px] text-zinc-400">
              点击右上角「开始测速」检测延迟
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {aiProbes.map((item) => (
              <div
                key={item.host}
                className="flex items-center justify-between rounded-xl border border-white/6 bg-black/30 px-3.5 py-2.5"
              >
                <div className="flex items-center gap-2.5">
                  {item.ok ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  ) : (
                    <XCircle className="h-4 w-4 text-rose-400" />
                  )}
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
                        item.ok ? "bg-emerald-500/12 text-emerald-300" : "bg-white/6 text-zinc-300"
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
                  <span
                    className={
                      !item.ok
                        ? "text-rose-300"
                        : (item.latencyMs ?? 999) < 350
                          ? "text-emerald-300"
                          : "text-amber-300"
                    }
                  >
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
});
