import React from "react";
import { AlertTriangle, ArrowUpCircle, Power, ShieldCheck } from "lucide-react";
import { SegmentedControl, Switch } from "../ui/Controls";
import { canSwitchMode, describeEngine, ENGINE_MODE_OPTIONS, normalizeMode, type EngineTone } from "../../lib/engine";
import { api } from "../../lib/tauri";
import type { useEngine } from "../../hooks/useEngine";

const TONES: Record<EngineTone, { orb: string; text: string }> = {
  idle: { orb: "bg-zinc-500/15 text-zinc-400", text: "text-zinc-400" },
  busy: { orb: "bg-sky-500/15 text-sky-300", text: "text-sky-300" },
  ok: { orb: "bg-emerald-500/16 text-emerald-300", text: "text-emerald-300" },
  warn: { orb: "bg-amber-500/16 text-amber-300", text: "text-amber-300" },
  error: { orb: "bg-rose-500/14 text-rose-300", text: "text-rose-300" },
};

interface EngineToggleRowProps {
  engine: ReturnType<typeof useEngine>;
  verifying: boolean;
  variant?: "hero" | "compact";
}

export const EngineToggleRow: React.FC<EngineToggleRowProps> = ({ engine, verifying, variant = "compact" }) => {
  const hero = variant === "hero";
  const { status, pending, error, now, toggle, setMode } = engine;
  const view = describeEngine(status, { now, error, pending, verifying });
  const tone = TONES[view.tone];
  const isDirectRunning = status.phase === "running" && normalizeMode(status.mode) === "direct";
  const isPortOnly = status.phase === "running" && !isDirectRunning && !status.tunEnabled && !status.systemProxy;
  const Icon =
    view.tone === "error" || isDirectRunning || isPortOnly
      ? AlertTriangle
      : status.phase === "needsUpdate"
        ? ArrowUpCircle
        : view.tone === "ok"
          ? ShieldCheck
          : Power;

  return (
    <section
      className={`glass-card flex shrink-0 items-center rounded-2xl ${hero ? "h-[68px] gap-3.5 px-4" : "h-[54px] gap-3 px-3"} ${
        isDirectRunning || isPortOnly ? "ring-1 ring-inset ring-amber-500/40" : ""
      }`}
    >
      <span
        data-tone={view.tone}
        className={`engine-orb relative flex shrink-0 items-center justify-center rounded-full ${hero ? "h-10 w-10" : "h-8 w-8"} ${tone.orb}`}
      >
        {view.tone === "ok" && <span aria-hidden className="engine-orb-halo" />}
        {view.busy && <span aria-hidden className="engine-orb-arc" />}
        <Icon className={`relative ${hero ? "h-[18px] w-[18px]" : "h-4 w-4"}`} strokeWidth={2.1} />
      </span>

      <div className="min-w-0 flex-1" aria-live="polite">
        <div className={`truncate font-semibold tracking-tight text-zinc-100 ${hero ? "text-[15px]" : "text-[13px]"}`}>
          {view.headline}
        </div>
        <div className={`flex min-w-0 items-center gap-1.5 leading-tight ${hero ? "mt-1 text-[12px]" : "mt-0.5 text-[11.5px]"}`}>
          <span key={view.detail} title={view.hint || undefined} className={`engine-detail-enter truncate ${tone.text}`}>
            {view.detail}
          </span>
          {view.action === "profiles" && (
            <button
              type="button"
              onClick={() => api.openMainTab("profiles").catch(() => {})}
              className="shrink-0 whitespace-nowrap font-medium text-sky-300 underline-offset-2 hover:underline"
            >
              去导入
            </button>
          )}
          {view.action === "update" && (
            <button
              type="button"
              onClick={() => void engine.reinstall()}
              title="一次授权同步更新网络服务并自动恢复接管"
              className="shrink-0 whitespace-nowrap font-medium text-sky-300 underline-offset-2 hover:underline"
            >
              同步更新
            </button>
          )}
        </div>
      </div>

      {(hero ? canSwitchMode(status.phase, pending) : view.showMode) && (
        <SegmentedControl
          label="出站模式"
          size="sm"
          value={normalizeMode(status.mode)}
          options={ENGINE_MODE_OPTIONS}
          onChange={setMode}
        />
      )}
      <Switch checked={view.checked} onChange={(on) => void toggle(on)} label={view.checked ? "关闭代理" : "开启代理"} disabled={view.locked} />
    </section>
  );
};
