import React, { useEffect, useState } from "react";
import { Droplet, Sparkles, Square } from "lucide-react";
import {
  MAX_GLASS_TRANSPARENCY,
  applyGlassTransparency,
  describeGlassTier,
  normalizeGlassTransparency,
} from "../lib/theme";
import { IconTile, SegmentedControl } from "./ui/Controls";

interface GlassTransparencyControlProps {
  value: number | undefined;
  onCommit: (next: number) => void;
}

const PRESETS = [
  { id: "10", label: "实体", title: "高不透明度磨砂，适合复杂壁纸" },
  { id: "52", label: "均衡", title: "标准液态玻璃，兼顾层次与可读性" },
  { id: "78", label: "通透", title: "更多壁纸色彩透出，背景始终保持模糊" },
] as const;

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
  const activePreset = PRESETS.find((p) => Math.abs(draft - Number(p.id)) <= 4)?.id ?? null;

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
    <div className="ui-row ui-row-iconed px-3.5 pb-3.5 pt-2.5">
      <div className="flex min-h-[28px] items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <IconTile tone="bg-sky-500">
            <Sparkles className="h-[15px] w-[15px]" />
          </IconTile>
          <div className="min-w-0">
            <div className="text-[13px] text-zinc-100">液态玻璃</div>
            <div className="mt-0.5 font-mono-num text-[11.5px] text-zinc-500">
              {describeGlassTier(draft)} · {draft}%
            </div>
          </div>
        </div>
        <SegmentedControl
          label="玻璃预设"
          size="sm"
          value={activePreset}
          options={PRESETS}
          onChange={(id) => commit(Number(id))}
        />
      </div>

      <div className="mt-3 flex items-center gap-3 pl-[38px]">
        <Square className="h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden />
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
          className="liquid-slider min-w-0 flex-1"
          style={{ "--slider-fill": fillPct } as React.CSSProperties}
        />
        <Droplet className="h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden />
      </div>
    </div>
  );
};
