import { useCallback, useEffect, useRef, useState } from "react";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { engineToggleSteps, isEngineOn, normalizeMode, type EngineStep } from "../lib/engine";
import type { EngineMode, EngineStatus } from "../types/engine";

const INITIAL: EngineStatus = {
  phase: "stopped",
  mode: "rule",
  helperVersion: null,
  updateAvailable: false,
  restarts: 0,
  lastError: null,
  startedAtMs: null,
  profileId: null,
  profileName: null,
};

/** Browser preview has no backend: walk the same phases with realistic timings. */
const PREVIEW_INITIAL: EngineStatus = { ...INITIAL, phase: "notInstalled", profileName: "家宽 · 自有订阅" };
const PREVIEW_STEP_MS: Record<EngineStep, number> = { install: 1400, start: 1100, stop: 600 };

function previewStep(step: EngineStep, prev: EngineStatus): Promise<EngineStatus> {
  return new Promise((resolve) =>
    window.setTimeout(() => {
      if (step === "install") resolve({ ...prev, phase: "stopped", helperVersion: "preview" });
      else if (step === "start") resolve({ ...prev, phase: "running", startedAtMs: Date.now(), lastError: null });
      else resolve({ ...prev, phase: "stopped", startedAtMs: null });
    }, PREVIEW_STEP_MS[step])
  );
}

function runStep(step: EngineStep, prev: EngineStatus): Promise<EngineStatus> {
  if (!isTauriRuntime()) return previewStep(step, prev);
  if (step === "install") return api.engineInstallHelper();
  if (step === "start") return api.engineStart();
  return api.engineStop();
}

const message = (e: unknown): string => (typeof e === "string" ? e : e instanceof Error ? e.message : "操作失败");

export function useEngine(onEngaged?: () => void) {
  const [status, setStatus] = useState<EngineStatus>(() => (isTauriRuntime() ? INITIAL : PREVIEW_INITIAL));
  const [pending, setPending] = useState<EngineStep | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const statusRef = useRef(status);
  statusRef.current = status;
  const engagedRef = useRef(onEngaged);
  engagedRef.current = onEngaged;

  const refresh = useCallback(() => {
    if (!isTauriRuntime()) return;
    api.engineStatus().then(setStatus).catch(() => {});
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    refresh();
    subscribeEvent<EngineStatus>("engine://state", (next) => {
      if (active) setStatus(next);
    })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      unlisten?.();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const running = status.phase === "running";
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [running]);

  const runSteps = useCallback(
    async (steps: EngineStep[], engage: boolean) => {
      if (pending || steps.length === 0) return;
      setError(null);
      for (const step of steps) {
        setPending(step);
        try {
          const next = await runStep(step, statusRef.current);
          statusRef.current = next;
          setStatus(next);
        } catch (e) {
          setError(message(e));
          setPending(null);
          refresh();
          return;
        }
      }
      setPending(null);
      if (engage && isEngineOn(statusRef.current.phase)) engagedRef.current?.();
    },
    [pending, refresh]
  );

  const toggle = useCallback(
    (on: boolean) => runSteps(engineToggleSteps(statusRef.current.phase, on), on),
    [runSteps]
  );

  /** Re-runs the one-time authorization to replace an outdated service, resuming TUN if it was on. */
  const reinstall = useCallback(
    () => runSteps(isEngineOn(statusRef.current.phase) ? ["install", "start"] : ["install"], false),
    [runSteps]
  );

  const setMode = useCallback(
    async (mode: EngineMode) => {
      const prev = statusRef.current;
      if (normalizeMode(prev.mode) === mode) return;
      setError(null);
      setStatus({ ...prev, mode });
      if (!isTauriRuntime()) return;
      try {
        setStatus(await api.engineSetMode(mode));
      } catch (e) {
        setStatus(prev);
        setError(message(e));
      }
    },
    []
  );

  const uninstall = useCallback(async () => {
    setError(null);
    setPending("stop");
    try {
      const next = isTauriRuntime() ? await api.engineUninstallHelper() : { ...PREVIEW_INITIAL };
      setStatus(next);
    } catch (e) {
      setError(message(e));
    } finally {
      setPending(null);
    }
  }, []);

  return { status, pending, error, now, toggle, setMode, reinstall, uninstall };
}
