import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { useVisibleInterval } from "./useVisibleInterval";
import { requestGate } from "../lib/requestGate";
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

const PREVIEW_INITIAL: EngineStatus = { ...INITIAL, phase: "notInstalled", profileName: "示例 Clash 订阅" };
const demoRunning =
  !isTauriRuntime() && typeof window !== "undefined" && !["off", "empty"].includes(new URLSearchParams(window.location.search).get("sub") ?? "");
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
    }, PREVIEW_STEP_MS[step]),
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
let shared: EngineStatus = isTauriRuntime()
  ? INITIAL
  : demoRunning
    ? { ...PREVIEW_INITIAL, phase: "running", profileId: "preview-clash-1", helperVersion: "preview", startedAtMs: Date.now() }
    : PREVIEW_INITIAL;
let known = !isTauriRuntime();
let readFailed = false;
let operation: EngineStep | null = null;
let changing = false;
let engineListening = false;
let wakeListening = false;
const engineListeners = new Set<() => void>();
let lastFetch = 0;
const reads = requestGate();

export function isEngineBusy() {
  return operation !== null || changing || !!shared.dnsPending || ["installing", "starting", "recovering"].includes(shared.phase);
}

const notify = () => {
  for (const fn of engineListeners) fn();
};

function setPending(next: EngineStep | null) {
  operation = next;
  notify();
}

function publish(next: EngineStatus) {
  reads.invalidate();
  shared = next;
  known = true;
  readFailed = false;
  notify();
}

function fetchStatus(force = false) {
  if (!isTauriRuntime()) return;
  const now = Date.now();
  if (!force && (operation || changing || (known && now >= lastFetch && now - lastFetch < 1500))) return;
  const read = reads.start(force);
  if (!read) return;
  lastFetch = now;
  if (readFailed) {
    readFailed = false;
    notify();
  }
  api
    .engineStatus()
    .then((next) => {
      if (read.current()) publish(next);
    })
    .catch(() => {
      if (!read.current()) return;
      lastFetch = 0;
      readFailed = !known;
      notify();
    })
    .finally(read.finish);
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
    document.addEventListener("visibilitychange", () => {
      // 隐藏期间不会收到引擎事件。即使从菜单栏快速切回，也要核对是否已重新连接。
      if (document.visibilityState === "visible" && !operation && !changing) fetchStatus(true);
    });
  }
  return () => {
    engineListeners.delete(fn);
  };
}

const readEngine = () => shared;
const readKnown = () => known;
const readFailure = () => readFailed;
const readOperation = () => operation;
const readChanging = () => changing;

/** 只订阅本机引擎状态（不带每秒计时），供侧栏与顶栏判断代理是否由澄径接管。 */
export function useEngineStatus(): EngineStatus {
  const status = useSyncExternalStore(subscribeEngine, readEngine, readEngine);
  useEffect(() => fetchStatus(), []);
  return status;
}

export function useEngine(onEngaged?: () => void) {
  const status = useSyncExternalStore(subscribeEngine, readEngine, readEngine);
  const ready = useSyncExternalStore(subscribeEngine, readKnown, readKnown);
  const pending = useSyncExternalStore(subscribeEngine, readOperation, readOperation);
  const unavailable = useSyncExternalStore(subscribeEngine, readFailure, readFailure);
  const updating = useSyncExternalStore(subscribeEngine, readChanging, readChanging);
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
    if (running && !status.lastError) setError(null);
  }, [running, status.lastError]);
  const showUptime = running && Boolean(onEngaged);
  useEffect(() => {
    if (showUptime) setNow(Date.now());
  }, [showUptime]);
  useVisibleInterval(() => setNow(Date.now()), showUptime ? 30_000 : null);

  const runSteps = useCallback(
    async (steps: EngineStep[], engage: boolean, profileId?: string | null): Promise<boolean> => {
      if (operation || changing || !known || steps.length === 0) return false;
      setError(null);
      for (const step of steps) {
        setPending(step);
        try {
          const next = await runStep(step, statusRef.current, profileId);
          statusRef.current = next;
          setStatus(next);
          if (step === "start" && (next.phase !== "running" || next.lastError || (profileId && next.profileId !== profileId))) {
            throw new Error(next.lastError || "未确认目标订阅已启用，请刷新状态后重试");
          }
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
    [refresh],
  );

  const toggle = useCallback((on: boolean) => runSteps(engineToggleSteps(statusRef.current.phase, on, statusRef.current.updateAvailable), on), [runSteps]);

  const startProfile = useCallback(
    (profileId: string) => {
      const { phase, updateAvailable } = statusRef.current;
      const steps: EngineStep[] = phase === "notInstalled" || phase === "needsUpdate" || updateAvailable ? ["install", "start"] : ["start"];
      return runSteps(steps, true, profileId);
    },
    [runSteps],
  );

  const reinstall = useCallback(() => runSteps(isEngineOn(statusRef.current.phase) ? ["install", "start"] : ["install"], false), [runSteps]);

  const update = useCallback(
    async (patch: Partial<EngineStatus>, apply: () => Promise<EngineStatus>) => {
      if (!known || changing || operation) return;
      const prev = shared;
      const optimistic = { ...prev, ...patch };
      changing = true;
      setError(null);
      publish(optimistic);
      try {
        if (isTauriRuntime()) {
          const next = await apply();
          publish(next);
        }
      } catch (e) {
        if (shared === optimistic) publish(prev);
        setError(message(e));
        refresh();
      } finally {
        changing = false;
        notify();
      }
    },
    [refresh],
  );

  const setMode = useCallback(
    (mode: EngineMode) => {
      if (normalizeMode(shared.mode) !== mode) void update({ mode }, () => api.engineSetMode(mode));
    },
    [update],
  );

  const setTun = useCallback(
    (enabled: boolean) => {
      const current = shared.tunRequested ?? shared.tunEnabled;
      if (current !== enabled || shared.tunEnabled !== enabled) {
        void update({ tunEnabled: enabled, tunRequested: enabled }, () => api.engineSetTun(enabled));
      }
    },
    [update],
  );

  const setSystemProxy = useCallback(
    (enabled: boolean) => {
      const current = shared.systemProxyRequested ?? shared.systemProxy;
      if (current !== enabled || shared.systemProxy !== enabled) {
        void update({ systemProxy: enabled, systemProxyRequested: enabled }, () => api.engineSetSystemProxy(enabled));
      }
    },
    [update],
  );

  const uninstall = useCallback(async () => {
    if (!known || operation || changing) return;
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
    unavailable,
    updating,
    refresh,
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
