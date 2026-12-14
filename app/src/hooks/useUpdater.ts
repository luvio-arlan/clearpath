import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { CHECK_UNREACHABLE, FALLBACK_RELEASES_URL, formatUpdateError, isPeriodicCheckDue, nextPreviewVersion } from "../lib/updater";
import type { GitHubReleaseInfo } from "../types/telemetry";
import pkg from "../../package.json";
import { reportError } from "../lib/report";

const UPDATER_CHECK_TIMEOUT_MS = 20_000;
const UPDATER_DOWNLOAD_TIMEOUT_MS = 180_000;
const PERIODIC_WAKE_POLL_MS = 30 * 60 * 1000;

export type UpdateStage = "idle" | "checking" | "up-to-date" | "available" | "downloading" | "installing" | "error";

function isUpdatePreviewRequested(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const search = new URLSearchParams(window.location.search);
    if (search.get("preview") === "update") return true;
    const hash = window.location.hash;
    const hashQuery = hash.includes("?") ? hash.slice(hash.indexOf("?")) : "";
    return new URLSearchParams(hashQuery).get("preview") === "update";
  } catch {
    return false;
  }
}

function buildPreviewRelease(): GitHubReleaseInfo {
  const nextVer = nextPreviewVersion(pkg.version);
  return {
    currentVersion: pkg.version,
    latestVersion: nextVer,
    hasUpdate: true,
    releaseUrl: FALLBACK_RELEASES_URL,
    releaseNotes: [
      `v${nextVer} 让更新说明逐条可读，下载时显示速度与剩余时间。`,
      "",
      "### 新增",
      "- 更新说明逐条展示：设置页与更新页按「标题 + 说明」列出本次改动，用圆点颜色区分新增、修复与升级提示。",
      "- 下载速度与剩余时间：下载安装包时实时显示速度和预计剩余时间。",
      "",
      "### 修复",
      "- 后台检查更新失败时不再打断当前操作，下次唤醒或联网后自动重试。",
      "",
      "### 升级提示",
      "- **零手工干预**：覆盖安装后自动生效，订阅、线路与设置全部保留。",
      "",
      "### 工程",
      "- 更新说明解析补充单元测试。",
    ].join("\n"),
    publishedAt: new Date().toISOString(),
    updaterReady: true,
    downloadSize: 13_841_203,
  };
}

export function useUpdater(autoCheck: boolean) {
  const urlPreviewMode = useMemo(() => !isTauriRuntime() && isUpdatePreviewRequested(), []);
  const [previewMode, setPreviewMode] = useState<boolean>(urlPreviewMode);
  const [stage, setStage] = useState<UpdateStage>(() => (urlPreviewMode ? "downloading" : "idle"));
  const [releaseInfo, setReleaseInfo] = useState<GitHubReleaseInfo | null>(null);
  const previewRelease = useMemo(() => (previewMode ? buildPreviewRelease() : null), [previewMode]);
  const [tauriUpdate, setTauriUpdate] = useState<Update | null>(null);
  const [progressPct, setProgressPct] = useState<number>(() => (urlPreviewMode ? 24 : 0));
  const [downloadedBytes, setDownloadedBytes] = useState<number>(0);
  const [totalBytes, setTotalBytes] = useState<number>(() => (urlPreviewMode ? 28_600_000 : 0));
  const [bytesPerSec, setBytesPerSec] = useState<number>(0);
  const [stageDetail, setStageDetail] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const [overlayOpen, setOverlayOpen] = useState<boolean>(urlPreviewMode);

  const requestSeqRef = useRef(0);
  const stageRef = useRef<UpdateStage>(stage);
  const lastCheckedAtRef = useRef<number | null>(null);
  const tauriUpdateRef = useRef<Update | null>(null);
  const releaseInfoRef = useRef<GitHubReleaseInfo | null>(null);
  const installingRef = useRef(false);
  const checkRef = useRef<number | null>(null);
  const mountedRef = useRef(false);

  stageRef.current = stage;

  const publishRelease = useCallback((info: GitHubReleaseInfo) => {
    releaseInfoRef.current = info;
    setReleaseInfo(info);
  }, []);

  const replaceTauriUpdate = useCallback((next: Update | null) => {
    const prev = tauriUpdateRef.current;
    tauriUpdateRef.current = next;
    setTauriUpdate(next);
    if (prev && prev !== next) {
      void prev.close().catch(reportError("updater.close-handle"));
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeqRef.current++;
      checkRef.current = null;
      const handle = tauriUpdateRef.current;
      tauriUpdateRef.current = null;
      if (handle) {
        void handle.close().catch(reportError("updater.close-handle"));
      }
    };
  }, []);

  const hydrateTauriHandle = useCallback(
    (seq: number, expectedVersion?: string | null) => {
      if (!expectedVersion || tauriUpdateRef.current?.version === expectedVersion) return;
      check({ timeout: UPDATER_CHECK_TIMEOUT_MS })
        .then((upd) => {
          if (seq === requestSeqRef.current && upd?.version === expectedVersion) {
            replaceTauriUpdate(upd);
          } else if (upd) {
            void upd.close().catch(reportError("updater.close-handle"));
          }
        })
        .catch(reportError("updater.check"));
    },
    [replaceTauriUpdate],
  );

  // 浏览器预览：模拟一次检查，得到样例新版本，便于目测更新卡片。
  const simulatePreviewCheck = useCallback(
    (silent: boolean) => {
      if (silent) return;
      setStage("checking");
      window.setTimeout(() => {
        if (!mountedRef.current) return;
        publishRelease(buildPreviewRelease());
        setStage("available");
      }, 600);
    },
    [publishRelease],
  );

  // 检查阶段失败只说明暂时连不上，不是更新包有问题：回到常态并给一句中性说明，黄色错误只留给下载/安装。
  const markUnreachable = useCallback((err: unknown) => {
    reportError("updater.check")(err);
    setStage("idle");
    setErrorMsg(null);
    setStageDetail(CHECK_UNREACHABLE);
  }, []);

  const checkForUpdates = useCallback(
    async (silent = false) => {
      if (!isTauriRuntime()) return simulatePreviewCheck(silent);
      if (!mountedRef.current || installingRef.current || checkRef.current !== null) return;

      const seq = ++requestSeqRef.current;
      checkRef.current = seq;
      if (!silent) {
        setStage("checking");
        setStageDetail("正在通过加密通道核对官方签名发布清单…");
      }
      setErrorMsg(null);

      try {
        const gh = await api.checkGitHubRelease();
        if (seq !== requestSeqRef.current) return;

        const now = Date.now();
        lastCheckedAtRef.current = now;
        setLastCheckedAt(now);

        if (gh.latestVersion && !gh.hasUpdate) {
          publishRelease(gh);
          replaceTauriUpdate(null);
          setStage("up-to-date");
          setStageDetail(null);
          return;
        }

        if (gh.hasUpdate) {
          publishRelease(gh);
          if (tauriUpdateRef.current?.version !== gh.latestVersion || !gh.updaterReady) replaceTauriUpdate(null);
          setStage("available");
          setStageDetail(null);
          if (gh.updaterReady) {
            hydrateTauriHandle(seq, gh.latestVersion);
          }
          return;
        }

        try {
          const upd = await check({ timeout: UPDATER_CHECK_TIMEOUT_MS });
          if (seq !== requestSeqRef.current) {
            if (upd) void upd.close().catch(reportError("updater.close-handle"));
            return;
          }
          if (upd) {
            replaceTauriUpdate(upd);
            publishRelease({
              ...gh,
              latestVersion: upd.version,
              hasUpdate: true,
              releaseNotes: upd.body ?? gh.releaseNotes ?? null,
              publishedAt: upd.date ?? gh.publishedAt ?? null,
              updaterReady: true,
            });
            setStage("available");
            setStageDetail(null);
          } else {
            replaceTauriUpdate(null);
            publishRelease({
              ...gh,
              latestVersion: gh.currentVersion,
              hasUpdate: false,
            });
            setStage("up-to-date");
            setStageDetail(null);
          }
        } catch (err) {
          if (seq !== requestSeqRef.current) return;
          publishRelease(gh);
          replaceTauriUpdate(null);
          if (!silent) markUnreachable(err);
          else if (stageRef.current === "checking") setStage("idle");
        }
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        if (!silent) markUnreachable(err);
      } finally {
        if (checkRef.current === seq) checkRef.current = null;
      }
    },
    [hydrateTauriHandle, markUnreachable, publishRelease, replaceTauriUpdate, simulatePreviewCheck],
  );

  useEffect(() => {
    if (!autoCheck || !isTauriRuntime()) return;

    const startupTimer = window.setTimeout(() => {
      void checkForUpdates(true);
    }, 1500);

    const maybeRecheck = () => {
      if (installingRef.current) return;
      if (isPeriodicCheckDue(lastCheckedAtRef.current, Date.now())) {
        void checkForUpdates(true);
      }
    };

    const interval = window.setInterval(maybeRecheck, PERIODIC_WAKE_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") maybeRecheck();
    };
    window.addEventListener("online", maybeRecheck);
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      window.clearTimeout(startupTimer);
      window.clearInterval(interval);
      window.removeEventListener("online", maybeRecheck);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [autoCheck, checkForUpdates]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    subscribeEvent<GitHubReleaseInfo>("cockpit://update-available", (info) => {
      if (!active || !info.hasUpdate || installingRef.current) return;
      const seq = ++requestSeqRef.current;
      checkRef.current = null;
      const now = Date.now();
      lastCheckedAtRef.current = now;
      setLastCheckedAt(now);
      publishRelease(info);
      if (tauriUpdateRef.current?.version !== info.latestVersion || !info.updaterReady) replaceTauriUpdate(null);
      setStage("available");
      setStageDetail(null);
      setErrorMsg(null);
      if (info.updaterReady) {
        hydrateTauriHandle(seq, info.latestVersion);
      }
    })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(reportError("updater.subscribe"));
    return () => {
      active = false;
      unlisten?.();
    };
  }, [hydrateTauriHandle, publishRelease, replaceTauriUpdate]);

  useEffect(() => {
    if (!previewMode || !overlayOpen) return;
    const total = 28_600_000;
    let pct = 12;
    let phase: "downloading" | "verifying" | "extracting" = "downloading";
    let ticks = 0;

    setTotalBytes(total);
    setDownloadedBytes(Math.round((pct / 100) * total));
    setBytesPerSec(Math.round((total * 0.035) / 0.15));
    setProgressPct(pct);
    setStage("downloading");
    setStageDetail("更新期间您的 VPS 节点与本地代理连接不会中断");

    const timer = window.setInterval(() => {
      if (phase === "downloading") {
        pct = Math.min(100, pct + (pct < 58 ? 4 : 3));
        setProgressPct(pct);
        setDownloadedBytes(Math.round((pct / 100) * total));
        if (pct >= 100) {
          phase = "verifying";
          ticks = 0;
          setStage("installing");
          setStageDetail("正在校验 Ed25519 签名与安装包完整性…");
        }
      } else if (phase === "verifying") {
        ticks += 1;
        if (ticks >= 12) {
          phase = "extracting";
          ticks = 0;
          setStageDetail("正在安全替换应用并准备自动重启…");
        }
      } else {
        ticks += 1;
        if (ticks >= 9) {
          phase = "downloading";
          pct = 12;
          setStage("downloading");
          setProgressPct(pct);
          setDownloadedBytes(Math.round((pct / 100) * total));
          setStageDetail("更新期间您的 VPS 节点与本地代理连接不会中断");
        }
      }
    }, 150);

    return () => window.clearInterval(timer);
  }, [previewMode, overlayOpen]);

  const installUpdate = useCallback(async () => {
    if (installingRef.current) {
      setOverlayOpen(true);
      return;
    }

    if (!isTauriRuntime()) {
      setPreviewMode(true);
      setOverlayOpen(true);
      return;
    }
    if (!mountedRef.current) return;
    installingRef.current = true;
    const seq = ++requestSeqRef.current;
    checkRef.current = null;
    const info = releaseInfoRef.current;
    const expectedVersion = info?.hasUpdate ? info.latestVersion : null;
    let upd = tauriUpdateRef.current;
    if (upd && expectedVersion && upd.version !== expectedVersion) {
      replaceTauriUpdate(null);
      upd = null;
    } else if (upd) {
      tauriUpdateRef.current = null;
      setTauriUpdate(null);
    }

    setOverlayOpen(true);
    setErrorMsg(null);
    setProgressPct(0);
    setDownloadedBytes(0);
    setTotalBytes(0);
    setBytesPerSec(0);
    setStage("downloading");
    setStageDetail("正在连接签名更新服务器…");

    try {
      if (!upd && expectedVersion) {
        upd = await check({ timeout: UPDATER_CHECK_TIMEOUT_MS });
      }
      if (seq !== requestSeqRef.current) return;

      if (!upd || !expectedVersion || upd.version !== expectedVersion) {
        setStage("error");
        setStageDetail(null);
        setErrorMsg(
          info?.updaterReady === false
            ? "该版本暂未附带应用内自动更新包，请点击下方手动下载最新版本"
            : "当前构建未匹配到签名更新包，请点击下方手动下载最新版本",
        );
        return;
      }

      let downloaded = 0;
      let total = 0;
      let sampleAt = 0;
      let sampleBytes = 0;
      let rate = 0;
      setStageDetail("更新期间您的 VPS 节点与本地代理连接不会中断");

      await upd.download(
        (event) => {
          if (seq !== requestSeqRef.current) return;
          if (event.event === "Started") {
            total = event.data.contentLength ?? 0;
            downloaded = 0;
            sampleAt = performance.now();
            sampleBytes = 0;
            rate = 0;
            setTotalBytes(total);
            setDownloadedBytes(0);
          } else if (event.event === "Progress") {
            downloaded += event.data.chunkLength;
            setDownloadedBytes(downloaded);
            const now = performance.now();
            if (now - sampleAt >= 500) {
              const inst = ((downloaded - sampleBytes) * 1000) / (now - sampleAt);
              rate = rate > 0 ? rate * 0.6 + inst * 0.4 : inst;
              sampleAt = now;
              sampleBytes = downloaded;
              setBytesPerSec(Math.round(rate));
            }
            if (total > 0) {
              setProgressPct(Math.min(99, Math.round((downloaded / total) * 100)));
            }
          } else if (event.event === "Finished") {
            setBytesPerSec(0);
            setProgressPct(100);
            setStage("installing");
            setStageDetail("正在校验 Ed25519 签名并安全安装…");
          }
        },
        { timeout: UPDATER_DOWNLOAD_TIMEOUT_MS },
      );

      if (seq !== requestSeqRef.current) return;
      setProgressPct(100);
      setStage("installing");
      setStageDetail("正在保存历史记录并安装更新…");
      await api.prepareForUpdate().catch(reportError("updater.prepare"));
      await upd.install({ restartAfterInstall: true });
      setStageDetail("安装完成，正在自动重启 Clearpath…");
      await relaunch();
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setStage("error");
      setStageDetail(null);
      setErrorMsg(formatUpdateError(err));
    } finally {
      if (upd) await upd.close().catch(reportError("updater.close-handle"));
      installingRef.current = false;
    }
  }, [replaceTauriUpdate]);

  const retryUpdate = useCallback(() => {
    if (releaseInfo?.hasUpdate) {
      void installUpdate();
    } else {
      setOverlayOpen(true);
      void checkForUpdates(false);
    }
  }, [checkForUpdates, installUpdate, releaseInfo?.hasUpdate]);

  const dismissError = useCallback(() => {
    setErrorMsg(null);
    setStageDetail(null);
    setStage(releaseInfo?.hasUpdate ? "available" : "idle");
    setOverlayOpen(false);
  }, [releaseInfo?.hasUpdate]);

  const openOverlay = useCallback(() => {
    setOverlayOpen(true);
  }, []);

  const closeOverlay = useCallback(() => {
    setOverlayOpen(false);
    if (previewMode) {
      setPreviewMode(false);
      setStage("idle");
      setStageDetail(null);
      setProgressPct(0);
      setDownloadedBytes(0);
      setTotalBytes(0);
      setBytesPerSec(0);
    }
  }, [previewMode]);

  return {
    stage,
    releaseInfo: previewRelease ?? releaseInfo,
    hasNativeUpdater: Boolean(tauriUpdate || releaseInfo?.updaterReady),
    progressPct,
    downloadedBytes,
    totalBytes,
    bytesPerSec,
    stageDetail,
    errorMsg,
    lastCheckedAt,
    overlayOpen,
    previewMode,
    openOverlay,
    closeOverlay,
    checkForUpdates,
    installUpdate,
    retryUpdate,
    dismissError,
  };
}
