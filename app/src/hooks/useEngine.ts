import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { playCue } from "../lib/sound";
import { engineToggleSteps, isEngineOn, normalizeMode, type EngineStep } from "../lib/engine";
import type { EngineMode, EngineStatus } from "../types/engine";

const INITIAL: EngineStatus = {
  phase: "stopped",
  mode: "rule",
  tunEnabled: true,
  systemProxy: false,
  mixedPort: 7897,
  composeMode: "merge",
  helperVersion: null,
  updateAvailable: false,
  restarts: 0,
  lastError: null,
  startedAtMs: null,
  profileId: null,
  profileName: null,
};

const PREVIEW_INITIAL: EngineStatus = { ...INITIAL, phase: "notInstalled", profileName: "家宽 · 自有订阅" };
const PREVIEW_STEP_MS: Record<EngineStep, number> = { install: 1400, start: 1100, stop: 600 };

function previewStep(step: EngineStep, prev: EngineStatus, profileId?: string | null): Promise<EngineStatus> {
  return new Promise((resolve) =>
    window.setTimeout(() => {
      if (step === "install") resolve({ ...prev, phase: "stopped", helperVersion: "preview" });
      else if (step === "start")
        resolve({
          ...prev,
          phase: "running",
          startedAtMs: Date.now(),
          lastError: null,
          profileId: profileId ?? prev.profileId,
        });
      else resolve({ ...prev, phase: "stopped", startedAtMs: null });
    }, PREVIEW_STEP_MS[step])
  );
}

function runStep(step: EngineStep, prev: EngineStatus, profileId?: string | null): Promise<EngineStatus> {
  if (!isTauriRuntime()) return previewStep(step, prev, profileId);
  if (step === "install") return api.engineInstallHelper();
  if (step === "start") return api.engineStart(profileId);
  return api.engineStop();
}

const message = (e: unknown): string => (typeof e === "string" ? e : e instanceof Error ? e.message : "操作失败");

// 模块级共享：所有视图读同一份引擎状态，切页即时出数；未拿到首个真实状态前 known=false，
// 视图不要据此显示「代理未开启」或触发出口重测。
let shared: EngineStatus = isTauriRuntime() ? INITIAL : PREVIEW_INITIAL;
let known = !isTauriRuntime();
let engineListening = false;
let wakeListening = false;
const engineListeners = new Set<() => void>();
let lastFetch = 0;

function publish(next: EngineStatus) {
  shared = next;
  known = true;
  engineListeners.forEach((fn) => fn());
}

function fetchStatus(force = false) {
  if (!isTauriRuntime()) return;
  const now = Date.now();
  if (!force && known && now - lastFetch < 1500) return;
  lastFetch = now;
  api.engineStatus().then(publish).catch(() => {});
}

function subscribeEngine(fn: () => void) {
  engineListeners.add(fn);
  if (!engineListening && isTauriRuntime()) {
    engineListening = true;
    subscribeEvent<EngineStatus>("engine://state", publish).catch(() => {
      engineListening = false;
    });
  }
  if (!wakeListening && isTauriRuntime()) {
    wakeListening = true;
    window.addEventListener("focus", () => fetchStatus());
    document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && fetchStatus());
  }
  return () => {
    engineListeners.delete(fn);
  };
}

const readEngine = () => shared;
const readKnown = () => known;

/** 只订阅本机引擎状态（不带每秒计时），供侧栏与顶栏判断代理是否由澄径接管。 */
export function useEngineStatus(): EngineStatus {
  const status = useSyncExternalStore(subscribeEngine, readEngine, readEngine);
  useEffect(() => fetchStatus(), []);
  return status;
}

export function useEngine(onEngaged?: () => void) {
  const status = useSyncExternalStore(subscribeEngine, readEngine, readEngine);
  const ready = useSyncExternalStore(subscribeEngine, readKnown, readKnown);
  const [pending, setPending] = useState<EngineStep | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const statusRef = useRef(status);
  statusRef.current = status;
  const engagedRef = useRef(onEngaged);
  engagedRef.current = onEngaged;
  const setStatus = publish;

  const refresh = useCallback(() => fetchStatus(true), []);

  useEffect(() => fetchStatus(), []);

  const running = status.phase === "running";
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [running]);

  const runSteps = useCallback(
    async (steps: EngineStep[], engage: boolean, profileId?: string | null): Promise<boolean> => {
      if (pending || steps.length === 0) return false;
      setError(null);
      for (const step of steps) {
        setPending(step);
        try {
          const next = await runStep(step, statusRef.current, profileId);
          statusRef.current = next;
          setStatus(next);
        } catch (e) {
          setError(message(e));
          setPending(null);
          playCue("error");
          refresh();
          return false;
        }
      }
      setPending(null);
      if (engage && isEngineOn(statusRef.current.phase)) {
        playCue("success");
        engagedRef.current?.();
      }
      return true;
    },
    [pending, refresh]
  );

  const toggle = useCallback(
    (on: boolean) =>
      runSteps(
        engineToggleSteps(statusRef.current.phase, on, statusRef.current.updateAvailable),
        on
      ),
    [runSteps]
  );

  const startProfile = useCallback(
    (profileId: string) => {
      const { phase, updateAvailable } = statusRef.current;
      const steps: EngineStep[] =
        phase === "notInstalled" || phase === "needsUpdate" || updateAvailable
          ? ["install", "start"]
          : ["start"];
      return runSteps(steps, true, profileId);
    },
    [runSteps]
  );

  const reinstall = useCallback(
    () => runSteps(isEngineOn(statusRef.current.phase) ? ["install", "start"] : ["install"], false),
    [runSteps]
  );

  const setMode = useCallback(async (mode: EngineMode) => {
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
  }, []);

  const setTun = useCallback(async (enabled: boolean) => {
    const prev = statusRef.current;
    if (prev.tunEnabled === enabled) return;
    setError(null);
    setStatus({ ...prev, tunEnabled: enabled });
    if (!isTauriRuntime()) return;
    try {
      setStatus(await api.engineSetTun(enabled));
    } catch (e) {
      setStatus(prev);
      setError(message(e));
    }
  }, []);

  const setSystemProxy = useCallback(async (enabled: boolean) => {
    const prev = statusRef.current;
    if (prev.systemProxy === enabled) return;
    setError(null);
    setStatus({ ...prev, systemProxy: enabled });
    if (!isTauriRuntime()) return;
    try {
      setStatus(await api.engineSetSystemProxy(enabled));
    } catch (e) {
      setStatus(prev);
      setError(message(e));
    }
  }, []);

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

  return {
    status,
    ready,
    pending,
    error,
    now,
    toggle,
    startProfile,
    setMode,
    setTun,
    setSystemProxy,
    reinstall,
    uninstall,
  };
}
