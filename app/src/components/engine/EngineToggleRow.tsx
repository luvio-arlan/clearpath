import React from "react";
import { AlertTriangle, ArrowUpCircle, Waypoints } from "lucide-react";
import { SegmentedControl, Switch } from "../ui/Controls";
import { describeEngine, ENGINE_MODE_OPTIONS, normalizeMode, type EngineTone } from "../../lib/engine";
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
}

export const EngineToggleRow: React.FC<EngineToggleRowProps> = ({ engine, verifying }) => {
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
        : Waypoints;

  return (
    <section
      className={`glass-card flex h-[54px] shrink-0 items-center gap-3 rounded-2xl px-3 ${
        isDirectRunning || isPortOnly ? "ring-1 ring-inset ring-amber-500/40" : ""
      }`}
    >
      <span
        data-tone={view.tone}
        className={`engine-orb relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${tone.orb}`}
      >
        {view.tone === "ok" && <span aria-hidden className="engine-orb-halo" />}
        {view.busy && <span aria-hidden className="engine-orb-arc" />}
        <Icon className="relative h-4 w-4" strokeWidth={2.1} />
      </span>

      <div className="min-w-0 flex-1" aria-live="polite">
        <div className="truncate text-[13px] font-semibold tracking-tight text-zinc-100">
          {isDirectRunning
            ? "澄径内核 · 直连中"
            : status.phase === "running" && !status.tunEnabled
              ? status.systemProxy
                ? "澄径内核 · 系统代理"
                : "澄径内核 · 仅代理端口"
              : "接管全部流量"}
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11.5px] leading-tight">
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

      {view.showMode && (
        <SegmentedControl
          label="出站模式"
          size="sm"
          value={normalizeMode(status.mode)}
          options={ENGINE_MODE_OPTIONS}
          onChange={setMode}
        />
      )}
      <Switch checked={view.checked} onChange={(on) => void toggle(on)} label="接管全部流量" disabled={view.locked} />
    </section>
  );
};
