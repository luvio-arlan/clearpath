import { useCallback, useEffect, useRef, useState } from "react";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, isTauriRuntime } from "../lib/tauri";
import type { GitHubReleaseInfo } from "../types/telemetry";

const UPDATER_CHECK_TIMEOUT_MS = 6000;

export type UpdateStage =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "installing"
  | "error";

export function useUpdater(autoCheck = true) {
  const [stage, setStage] = useState<UpdateStage>("idle");
  const [releaseInfo, setReleaseInfo] = useState<GitHubReleaseInfo | null>(null);
  const [tauriUpdate, setTauriUpdate] = useState<Update | null>(null);
  const [progressPct, setProgressPct] = useState<number>(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const checkForUpdates = useCallback(async (silent = false) => {
    if (!isTauriRuntime()) return;
    const seq = ++requestSeqRef.current;
    if (!silent) setStage("checking");
    setErrorMsg(null);
    try {
      const gh = await api.checkGitHubRelease();
      if (seq !== requestSeqRef.current) return;

      // Fast path: GitHub API succeeded and confirms we are already on the latest version.
      // Skip the redundant `latest.json` redirect round-trip so version & "已是最新" appear together immediately.
      if (gh.latestVersion && !gh.hasUpdate) {
        setReleaseInfo(gh);
        setTauriUpdate(null);
        setStage("up-to-date");
        return;
      }

      // Update available via GitHub Releases: surface immediately, then hydrate signed updater handle if ready.
      if (gh.hasUpdate) {
        setReleaseInfo(gh);
        setTauriUpdate(null);
        setStage("available");
        if (gh.updaterReady) {
          check({ timeout: UPDATER_CHECK_TIMEOUT_MS })
            .then((upd) => {
              if (seq === requestSeqRef.current && upd) {
                setTauriUpdate(upd);
              }
            })
            .catch(() => {
              // Unsigned dev build or transient download-host error: keep Release link fallback
            });
        }
        return;
      }

      // Fallback when GitHub REST API failed or hit anonymous rate limit: query signed `latest.json` directly.
      try {
        const upd = await check({ timeout: UPDATER_CHECK_TIMEOUT_MS });
        if (seq !== requestSeqRef.current) return;
        if (upd) {
          setTauriUpdate(upd);
          setReleaseInfo({
            ...gh,
            latestVersion: upd.version,
            hasUpdate: true,
            updaterReady: true,
          });
          setStage("available");
        } else {
          setTauriUpdate(null);
          setReleaseInfo({
            ...gh,
            latestVersion: gh.currentVersion,
            hasUpdate: false,
          });
          setStage("up-to-date");
        }
      } catch {
        if (seq !== requestSeqRef.current) return;
        setReleaseInfo(gh);
        if (!silent) {
          setStage("error");
          setErrorMsg("检查更新失败，请检查网络或稍后重试");
        } else {
          setStage("idle");
        }
      }
    } catch (e) {
      if (seq !== requestSeqRef.current) return;
      if (!silent) {
        setStage("error");
        setErrorMsg(e instanceof Error ? e.message : String(e));
      }
    }
  }, []);

  useEffect(() => {
    if (!autoCheck || !isTauriRuntime()) return;
    const timer = setTimeout(() => {
      checkForUpdates(true);
    }, 1500);
    return () => clearTimeout(timer);
  }, [autoCheck, checkForUpdates]);

  const installUpdate = useCallback(async () => {
    if (tauriUpdate) {
      setStage("downloading");
      setProgressPct(0);
      let downloaded = 0;
      let total = 0;
      try {
        await tauriUpdate.downloadAndInstall((event) => {
          if (event.event === "Started") {
            total = event.data.contentLength ?? 0;
          } else if (event.event === "Progress") {
            downloaded += event.data.chunkLength;
            if (total > 0) {
              setProgressPct(Math.min(99, Math.round((downloaded / total) * 100)));
            }
          } else if (event.event === "Finished") {
            setProgressPct(100);
            setStage("installing");
          }
        });
        await relaunch();
      } catch (e) {
        setStage("error");
        setErrorMsg(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    if (releaseInfo?.releaseUrl) {
      await openUrl(releaseInfo.releaseUrl);
    }
  }, [tauriUpdate, releaseInfo]);

  return {
    stage,
    releaseInfo,
    hasNativeUpdater: Boolean(tauriUpdate),
    progressPct,
    errorMsg,
    checkForUpdates,
    installUpdate,
  };
}
