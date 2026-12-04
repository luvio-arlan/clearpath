import React from "react";
import { Radio, RefreshCw, ShieldCheck, Wand2, Zap } from "lucide-react";
import type { WifiFixAction } from "../../types/telemetry";

interface WifiEmptyStateProps {
  busy: boolean;
  isRunningDiag: boolean;
  isRunningFix: boolean;
  onRunDiag: (deep: boolean) => void;
  onRunSafeFix: (action: WifiFixAction) => void;
}

/** First-run hero + capability showcase shown before any Wi-Fi report exists. */
export const WifiEmptyState: React.FC<WifiEmptyStateProps> = ({
  busy,
  isRunningDiag,
  isRunningFix,
  onRunDiag,
  onRunSafeFix,
}) => (
  <div className="space-y-3.5">
    {/* Editorial Empty-State Hero */}
    <div className="glass-card rounded-2xl px-8 py-9 text-center">
      <div className="mx-auto inline-flex items-center gap-2 rounded-full border border-white/10 bg-black/25 px-3 py-1 text-[11px] font-medium text-zinc-400">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
        <span>串行射频体检 · 约 6 秒出结果</span>
      </div>

      <h4 className="mt-4 text-[20px] font-semibold tracking-tight text-zinc-100">
        查清本地 Wi-Fi 掉速与抖动的真正根源
      </h4>
      <p className="mx-auto mt-2 max-w-[520px] text-[12.5px] leading-relaxed text-zinc-400">
        依次检测频段降频、5GHz 邻频拥堵、网关与公网跳点延迟及 Bufferbloat 缓冲膨胀；所有本机调优均遵守零风控红线，不改代理规则与出口 IP。
      </p>

      <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
        <button
          onClick={() => onRunDiag(false)}
          disabled={busy}
          className="inline-flex items-center gap-2 whitespace-nowrap rounded-xl bg-emerald-500 px-5 py-2.5 text-[12.5px] font-semibold text-zinc-950 shadow-sm transition hover:bg-emerald-400 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isRunningDiag ? "animate-spin" : ""}`} />
          {isRunningDiag ? "体检中..." : "开始快速体检"}
        </button>
        <button
          onClick={() => onRunSafeFix("auto_tune_all")}
          disabled={busy}
          className="inline-flex items-center gap-2 whitespace-nowrap rounded-xl border border-white/10 bg-white/6 px-4 py-2.5 text-[12.5px] font-medium text-zinc-200 transition hover:bg-white/12 disabled:opacity-50"
          title="自动置顶 Wi-Fi 优先级、2.4GHz 拉回 5GHz、清理陈旧 DNS 缓存并验真 TUN"
        >
          <Wand2 className={`h-3.5 w-3.5 text-emerald-400 ${isRunningFix ? "animate-pulse" : ""}`} />
          {isRunningFix ? "调优中..." : "一键自动调优"}
        </button>
        <button
          onClick={() => onRunDiag(true)}
          disabled={busy}
          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/8 bg-black/25 px-4 py-2.5 text-[12.5px] font-medium text-zinc-300 transition hover:bg-white/10 disabled:opacity-50"
        >
          <Zap className="h-3.5 w-3.5 text-amber-400" />
          深度 RPM 测速
        </button>
      </div>
    </div>

    {/* 3-Column Capability Showcase */}
    <div className="grid grid-cols-3 gap-3.5">
      {[
        {
          step: "01",
          icon: Radio,
          tone: "text-emerald-400",
          title: "射频与拥堵透视",
          desc: "扫描当前频段、信道频宽、SNR 信噪比与 5GHz 邻频干扰密度，精准定位降频元凶。",
        },
        {
          step: "02",
          icon: Wand2,
          tone: "text-sky-400",
          title: "安全本机调优",
          desc: "一键置顶 Wi-Fi 网卡优先级、2.4GHz 拉回 5GHz、刷新陈旧 DNS 缓存并验真 TUN 状态。",
        },
        {
          step: "03",
          icon: ShieldCheck,
          tone: "text-amber-400",
          title: "路由与 AI 协防",
          desc: "识别路由器品牌并给出最优 5GHz 信道方案，同时可导出脱敏诊断包交由 AI 深度排查。",
        },
      ].map((item) => {
        const Icon = item.icon;
        return (
          <div
            key={item.step}
            className="glass-card glass-card-hover flex flex-col justify-between rounded-2xl p-4"
          >
            <div>
              <div className="flex items-center justify-between">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-white/8 bg-black/25">
                  <Icon className={`h-4 w-4 ${item.tone}`} />
                </div>
                <span className="font-mono-num text-[11px] font-medium text-zinc-500">
                  {item.step}
                </span>
              </div>
              <div className="mt-3 text-[13.5px] font-semibold text-zinc-100">{item.title}</div>
              <p className="mt-1.5 text-[12px] leading-relaxed text-zinc-400">{item.desc}</p>
            </div>
          </div>
        );
      })}
    </div>

    {/* Quiet Diagnostic Scope Footer */}
    <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3 text-[11.5px] text-zinc-400">
      <span className="font-medium text-zinc-300">覆盖检测项</span>
      <div className="flex flex-wrap items-center gap-2 font-mono-num text-[11px]">
        {["2.4G / 5GHz 频宽", "5GHz 邻频柱状图", "网关 · 公网 · VPS 归因", "TUN 零改动验真"].map(
          (label) => (
            <span
              key={label}
              className="rounded-lg border border-white/8 bg-black/25 px-2.5 py-1 text-zinc-300"
            >
              {label}
            </span>
          )
        )}
      </div>
    </div>
  </div>
);
