import { useCallback, useRef, useState, type MutableRefObject } from "react";
import { api, isTauriRuntime } from "../lib/tauri";
import { startPendingJob } from "../lib/pendingJobs";
import type { LocalWifiReport, WifiDiagProgress, WifiFixAction, WifiQuickFixResult } from "../types/telemetry";

const finishProgress = (prev: WifiDiagProgress | null) => (prev ? { ...prev, running: false, percent: 100 } : null);

function fixFailureMessage(completed: boolean, error: unknown): string {
  if (completed) return "操作已结束，复测失败。请重新体检。";
  return typeof error === "string" ? error : "快捷修复执行失败";
}

/** 本机 Wi-Fi 体检与安全调优。revision 防止启动回填覆盖期间推送的新报告。 */
export function useWifiDiagnostics(jobs: MutableRefObject<Map<string, symbol>>, showToast: (msg: string) => void) {
  const revision = useRef(0);
  const [report, setReport] = useState<LocalWifiReport | null>(null);
  const [prevReport, setPrevReport] = useState<LocalWifiReport | null>(null);
  const [progress, setProgress] = useState<WifiDiagProgress | null>(null);
  const [lastFix, setLastFix] = useState<WifiQuickFixResult | null>(null);
  const [isRunningDiag, setIsRunningDiag] = useState(false);
  const [isRunningFix, setIsRunningFix] = useState(false);

  const receive = useCallback((next: LocalWifiReport) => {
    revision.current++;
    setReport(next);
  }, []);

  /** 启动回填：取快照前记下 revision，回填时若已有更新的报告到达则放弃。 */
  const beginHydrate = useCallback(() => {
    const since = revision.current;
    return (cached: LocalWifiReport | null) => {
      if (revision.current === since) setReport(cached);
    };
  }, []);

  const runDiag = useCallback(
    async (includeSpeedTest: boolean) => {
      if (!isTauriRuntime()) {
        showToast("预览模式下已展示 Wi-Fi 深度体检示例");
        return;
      }
      const job = startPendingJob(jobs.current, "wifi");
      if (!job) return;
      const since = revision.current;
      setLastFix(null);
      setPrevReport(null);
      setIsRunningDiag(true);
      setProgress({
        running: true,
        mode: includeSpeedTest ? "deep" : "quick",
        stepIndex: 1,
        totalSteps: includeSpeedTest ? 5 : 4,
        percent: 8,
        stageLabel: "准备检测 Wi-Fi…",
        detail: "依次检查无线信号和连接状态，保留当前网络设置",
      });
      try {
        const next = await api.runLocalWifiDiag(includeSpeedTest);
        if (!job.current()) return;
        if (since === revision.current) receive(next);
        showToast(next.score == null ? "Wi-Fi 样本不足，暂不评分" : next.error ? "Wi-Fi 体检完成，部分指标未测得" : `Wi-Fi 体检完成，${next.score}/100 分`);
      } catch {
        if (job.current()) showToast("本机 Wi-Fi 体检调用失败");
      } finally {
        if (job.finish()) {
          setIsRunningDiag(false);
          setProgress(finishProgress);
        }
      }
    },
    [jobs, receive, showToast],
  );

  const runSafeFix = useCallback(
    async (action: WifiFixAction) => {
      if (!isTauriRuntime()) {
        showToast("预览模式下已演示自动调优");
        return;
      }
      const job = startPendingJob(jobs.current, "wifi");
      if (!job) return;
      setIsRunningFix(true);
      setPrevReport(null);
      setLastFix(null);
      let completed = false;
      setProgress({
        running: true,
        mode: "tune",
        stepIndex: 1,
        totalSteps: action === "auto_tune_all" ? 4 : 1,
        percent: 12,
        stageLabel: action === "auto_tune_all" ? "正在启动一键自动调优..." : "正在执行单项优化...",
        detail: "保留代理规则和 DNS 服务器设置，网络连接可能短暂中断",
      });
      try {
        const res = await api.runWifiSafeFix(action);
        if (!job.current()) return;
        completed = true;
        setLastFix(res);
        showToast(res.message);
        if (!res.ok && res.steps[0]?.status === "failed") return;
        const since = revision.current;
        const fresh = await api.runLocalWifiDiag(false);
        if (!job.current()) return;
        if (since === revision.current) receive(fresh);
        setPrevReport(report);
        if (fresh.score == null) showToast("复测样本不足，请检查当前网络连接");
      } catch (err) {
        if (!job.current()) return;
        showToast(fixFailureMessage(completed, err));
      } finally {
        if (job.finish()) {
          setIsRunningFix(false);
          setProgress(finishProgress);
        }
      }
    },
    [jobs, receive, report, showToast],
  );

  return { report, prevReport, progress, lastFix, isRunningDiag, isRunningFix, setReport, setProgress, receive, beginHydrate, runDiag, runSafeFix };
}
