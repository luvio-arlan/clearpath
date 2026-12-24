import type React from "react";
import { AlertTriangle, ArrowUpCircle, Loader2, Power, Route } from "lucide-react";
import { SegmentedControl, Switch } from "../ui/Controls";
import { canSwitchMode, describeEngine, formatUptime, ENGINE_MODE_OPTIONS, normalizeMode, type EngineTone } from "../../lib/engine";
import { api } from "../../lib/tauri";
import type { useEngine } from "../../hooks/useEngine";
import { reportError } from "../../lib/report";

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
  onProfiles?: () => void;
  variant?: "hero" | "compact";
}

function engineIcon(tone: EngineTone, phase: string) {
  if (tone === "error" || (tone === "warn" && phase === "running")) return AlertTriangle;
  if (phase === "needsUpdate") return ArrowUpCircle;
  return tone === "ok" ? Route : Power;
}

/** 正常运行时只报时长，其余状态给出说明。 */
const EngineDetail: React.FC<{ uptime: string; detail: string; hint?: string | null; tone: string }> = ({ uptime, detail, hint, tone }) =>
  uptime ? (
    <span title={detail} className="truncate font-mono-num text-zinc-400">
      {uptime === "刚刚" ? "刚刚连接" : uptime}
    </span>
  ) : (
    <span key={detail} title={hint || undefined} className={`engine-detail-enter truncate ${tone}`}>
      {detail}
    </span>
  );

export const EngineToggleRow: React.FC<EngineToggleRowProps> = ({ engine, verifying, onProfiles, variant = "compact" }) => {
  const hero = variant === "hero";
  const { status, pending, error, now, toggle, setMode } = engine;
  const view = describeEngine(status, { now, error, pending, verifying, captureBadge: hero });
  if (engine.unavailable) {
    return (
      <section role="alert" className={`glass-card flex shrink-0 items-center gap-2 rounded-2xl px-4 ${hero ? "connection-bar" : "h-[60px]"}`}>
        <AlertTriangle className="h-4 w-4 text-amber-400" />
        <span className="min-w-0 flex-1 truncate text-[13px]">无法读取连接状态</span>
        <button type="button" className="lg-glass-pill h-9 rounded-xl px-3 text-[12px]" onClick={engine.refresh}>
          重试
        </button>
      </section>
    );
  }
  const tone = TONES[view.tone];
  const connected = hero && view.tone === "ok";
  const uptime = connected && !verifying && !view.action ? formatUptime(status.startedAtMs, now) : "";
  const label = view.checked ? "断开连接" : view.tone === "error" ? "重新连接" : "开启代理";
  const Icon = engineIcon(view.tone, status.phase);

  return (
    <section
      data-state={view.tone}
      className={`glass-card flex shrink-0 items-center rounded-2xl ${hero ? "connection-bar gap-4 px-5" : "h-[60px] gap-3 px-3"} ${
        view.tone === "warn" && status.phase === "running" ? "ring-1 ring-inset ring-amber-500/40" : ""
      }`}
    >
      <span
        data-tone={view.tone}
        className={`engine-orb relative flex shrink-0 items-center justify-center rounded-full ${hero ? "h-[48px] w-[48px]" : "h-8 w-8"} ${tone.orb}`}
      >
        {view.tone === "ok" && <span aria-hidden className="engine-orb-halo" />}
        {view.busy && <span aria-hidden className="engine-orb-arc" />}
        <Icon className={`relative ${hero ? "h-[22px] w-[22px]" : "h-4 w-4"}`} strokeWidth={2.1} />
      </span>

      <div className="min-w-0 flex-1" aria-live="polite">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={`truncate font-semibold tracking-tight text-zinc-100 ${hero ? "text-[20px]" : "text-[13px]"}`}>
            {engine.ready ? view.headline : "正在读取连接状态"}
          </span>
          {connected && (
            <span className="shrink-0 rounded-md bg-emerald-500/12 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-300">
              {status.tunEnabled ? "TUN" : "系统代理"}
            </span>
          )}
        </div>
        <div className={`flex min-w-0 items-center gap-1.5 leading-tight ${hero ? "mt-1 text-[12px]" : "mt-1 text-[11.5px]"}`}>
          <EngineDetail uptime={uptime} detail={engine.ready ? view.detail : "请稍候…"} hint={view.hint} tone={tone.text} />
          {view.action === "profiles" && (
            <button
              type="button"
              onClick={onProfiles ?? (() => void api.openMainTab("profiles").catch(reportError("nav.open-profiles")))}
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

      {engine.ready && (hero ? canSwitchMode(status.phase, pending) : view.showMode) && (
        <SegmentedControl
          disabled={engine.updating || !!pending}
          label="出站模式"
          size={hero ? "md" : "sm"}
          value={normalizeMode(status.mode)}
          options={ENGINE_MODE_OPTIONS}
          onChange={setMode}
        />
      )}
      {hero ? (
        <button
          type="button"
          disabled={!engine.ready || engine.updating || view.locked || pending !== null}
          aria-busy={view.busy}
          onClick={() => void toggle(!view.checked)}
          aria-label={label}
          data-intent={view.checked ? "stop" : "start"}
          className={`connection-action ${view.checked ? "" : "lg-cta"}`}
        >
          {view.locked && view.busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Power className="h-5 w-5" />}
          {!engine.ready || (view.busy && view.locked) ? "请稍候" : view.checked ? "断开" : label}
        </button>
      ) : (
        <Switch
          checked={view.checked}
          onChange={(on) => void toggle(on)}
          label={label}
          disabled={!engine.ready || engine.updating || !!pending || view.locked}
        />
      )}
    </section>
  );
};
