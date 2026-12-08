import React, { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import {
  MAX_GLASS_TRANSPARENCY,
  applyGlassTransparency,
  describeGlassTier,
  normalizeGlassTransparency,
} from "../lib/theme";

interface GlassTransparencyControlProps {
  value: number | undefined;
  onCommit: (next: number) => void;
}

const PRESETS: Array<{ label: string; value: number; tip: string }> = [
  { label: "实体", value: 10, tip: "高不透明度雾面玻璃，适合高对比复杂壁纸" },
  { label: "均衡", value: 52, tip: "Apple 标准液态玻璃通透度，兼顾层次与可读性" },
  { label: "通透", value: 78, tip: "晶莹液态玻璃，启用更高折射透光效果" },
];

export const GlassTransparencyControl: React.FC<GlassTransparencyControlProps> = ({
  value,
  onCommit,
}) => {
  const persisted = normalizeGlassTransparency(value);
  const [draft, setDraft] = useState(persisted);

  useEffect(() => {
    setDraft(persisted);
  }, [persisted]);

  const fillPct = `${((draft / MAX_GLASS_TRANSPARENCY) * 100).toFixed(1)}%`;

  const handleDrag = (nextRaw: number) => {
    const next = normalizeGlassTransparency(nextRaw);
    setDraft(next);
    applyGlassTransparency(next, false);
  };

  const commit = (nextRaw: number) => {
    const next = normalizeGlassTransparency(nextRaw);
    setDraft(next);
    applyGlassTransparency(next, true);
    if (next !== persisted) onCommit(next);
  };

  return (
    <div className="mt-3.5 rounded-xl border border-white/7 bg-black/30 px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            <span className="text-[12.5px] font-medium text-zinc-100">液态玻璃透明度</span>
            <span className="font-mono-num shrink-0 whitespace-nowrap rounded-full border border-sky-500/25 bg-sky-500/12 px-2 py-0.5 text-[11px] font-medium text-sky-300">
              {draft}% · {describeGlassTier(draft)}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-zinc-400">
            实时调节主窗口、状态栏面板与悬浮提示框的玻璃通透度
          </div>
        </div>

        <div className="flex items-center gap-1 rounded-xl bg-black/35 p-1">
          {PRESETS.map((preset) => {
            const active = Math.abs(draft - preset.value) <= 4;
            return (
              <button
                key={preset.label}
                type="button"
                title={preset.tip}
                onClick={() => commit(preset.value)}
                className={`shrink-0 cursor-pointer whitespace-nowrap rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition ${
                  active
                    ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500/40"
                    : "text-zinc-400 hover:bg-white/10"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-3 flex items-center gap-3.5">
        <div className="min-w-0 flex-1">
          <input
            type="range"
            aria-label="液态玻璃透明度"
            min={0}
            max={MAX_GLASS_TRANSPARENCY}
            step={1}
            value={draft}
            onChange={(e) => handleDrag(Number(e.target.value))}
            onPointerUp={(e) => commit(Number(e.currentTarget.value))}
            onKeyUp={(e) => commit(Number(e.currentTarget.value))}
            onBlur={(e) => commit(Number(e.currentTarget.value))}
            className="liquid-slider"
            style={{ "--slider-fill": fillPct } as React.CSSProperties}
          />
          <div className="mt-1.5 flex items-center justify-between font-mono-num text-[11px] text-zinc-400">
            <span>0% 实体</span>
            <span>52% 均衡</span>
            <span>{MAX_GLASS_TRANSPARENCY}% 通透</span>
          </div>
        </div>

        {/* Live miniature Liquid Glass optical preview swatch */}
        <div
          title="当前玻璃材质实时光学预览"
          className="relative h-11 w-24 shrink-0 overflow-hidden rounded-xl border border-white/12 p-1.5"
          style={{
            background:
              "radial-gradient(circle at 22% 28%, #10b981 0%, transparent 56%), radial-gradient(circle at 80% 72%, #38bdf8 0%, transparent 58%), linear-gradient(135deg, #1e293b, #0f172a)",
          }}
        >
          <div className="glass-card flex h-full w-full items-center justify-center rounded-lg text-[11px] font-medium text-zinc-100">
            Glass
          </div>
        </div>
      </div>
    </div>
  );
};
