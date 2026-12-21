import { useCallback, useEffect, useRef, useState } from "react";
import { reuseExitForHost } from "../lib/ruleExits";
import { api } from "../lib/tauri";
import type { ExitIpDetail, ExitProfileSnapshot, RouteTrace } from "../types/engine";

export interface RouteTraceState {
  host: string | null;
  trace: RouteTrace | null;
  tracing: boolean;
  exit: ExitIpDetail | null;
  probing: boolean;
  error: string | null;
}

const IDLE: RouteTraceState = { host: null, trace: null, tracing: false, exit: null, probing: false, error: null };
const errText = (e: unknown, fallback: string) => (typeof e === "string" ? e : fallback);

/**
 * 让内核真实走一遍：先取命中规则与出站链，再按出站节点实测出口 IP。
 * 出站节点正是出口画像的当前节点时直接复用画像结果，不重复探测。
 */
export function useRouteTrace(host: string | null, enabled: boolean, profile: ExitProfileSnapshot | null) {
  const [state, setState] = useState<RouteTraceState>(IDLE);
  const seq = useRef(0);
  const profileRef = useRef(profile);
  profileRef.current = profile;

  const run = useCallback(async (target: string, fresh: boolean) => {
    const id = ++seq.current;
    const alive = () => seq.current === id;
    setState({ ...IDLE, host: target, tracing: true });
    let trace: RouteTrace;
    try {
      trace = await api.traceRoute(target);
    } catch (e) {
      if (alive()) setState({ ...IDLE, host: target, error: errText(e, "内核实测失败") });
      return;
    }
    if (!alive()) return;
    const leaf = trace.outcome === "proxy" ? trace.chains[0] : undefined;
    const reuse = fresh ? null : reuseExitForHost(target, leaf, profileRef.current);
    setState({ ...IDLE, host: target, trace, exit: reuse, probing: Boolean(leaf && !reuse) });
    if (!leaf || reuse) return;
    try {
      const exit = await api.probeNodeExit(leaf, fresh, target);
      if (alive()) setState((s) => ({ ...s, exit, probing: false }));
    } catch (e) {
      if (alive()) setState((s) => ({ ...s, probing: false, error: errText(e, "出口实测失败") }));
    }
  }, []);

  useEffect(() => {
    if (!enabled || !host) {
      seq.current++;
      setState(IDLE);
      return;
    }
    const timer = window.setTimeout(() => void run(host, false), 550);
    return () => {
      window.clearTimeout(timer);
      // 切换目标后立即作废旧请求，避免在防抖期间继续探测旧出口。
      seq.current++;
    };
  }, [host, enabled, run]);

  const retry = useCallback(() => {
    if (enabled && host) void run(host, true);
  }, [enabled, host, run]);

  return { ...state, retry };
}
