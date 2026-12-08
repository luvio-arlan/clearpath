import React, { useEffect } from "react";
import { ArrowDownToLine, ExternalLink, Minimize2, RotateCw, Sparkles, X } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isTauriRuntime } from "../lib/tauri";
import {
  FALLBACK_RELEASES_URL,
  formatTagVersion,
  formatTransferProgress,
  summarizeReleaseNotes,
} from "../lib/updater";
import type { GitHubReleaseInfo } from "../types/telemetry";
import type { UpdateStage } from "../hooks/useUpdater";
import {
  UpdateMeterBar,
  UpdateOrbitalSpinner,
  UpdateShimmerText,
  type OrbitalSpinnerStatus,
} from "./UpdatePrimitives";
import pkg from "../../package.json";

export interface AppUpdateViewProps {
  stage: UpdateStage;
  releaseInfo: GitHubReleaseInfo | null;
  progressPct: number;
  downloadedBytes: number;
  totalBytes: number;
  stageDetail: string | null;
  errorMsg: string | null;
  previewMode?: boolean;
  onDragMouseDown: React.MouseEventHandler<HTMLElement>;
  onMinimize: () => void;
  onInstall: () => void;
  onRetry: () => void;
  onDismissError: () => void;
}

function resolveOrbitalStatus(stage: UpdateStage): OrbitalSpinnerStatus {
  switch (stage) {
    case "installing":
      return "verifying";
    case "up-to-date":
      return "complete";
    case "error":
      return "failed";
    default:
      return "running";
  }
}

function resolveHeadline(stage: UpdateStage): string {
  switch (stage) {
    case "checking":
      return "正在检查 Clearpath 更新";
    case "available":
      return "发现 Clearpath 新版本";
    case "downloading":
      return "正在更新 Clearpath";
    case "installing":
      return "正在安全安装 Clearpath";
    case "up-to-date":
      return "Clearpath 已是最新版本";
    case "error":
      return "更新暂未完成";
    default:
      return "正在更新 Clearpath";
  }
}

function resolveSubtitle(
  stage: UpdateStage,
  releaseInfo: GitHubReleaseInfo | null,
  stageDetail: string | null,
  errorMsg: string | null,
  currentTag: string,
): string {
  switch (stage) {
    case "checking":
      return "正在通过加密通道核对官方签名发布清单…";
    case "downloading":
      return stageDetail || "更新期间您的 VPS 节点与本地代理连接不会中断";
    case "installing":
      return stageDetail || "正在校验 Ed25519 签名并准备自动重启…";
    case "up-to-date":
      return `当前版本 ${currentTag} 已为最新正式版`;
    case "available":
      return summarizeReleaseNotes(releaseInfo?.releaseNotes, 96);
    case "error":
      return errorMsg || "自动更新未能完成，请重试或点击下方手动下载最新版本";
    default:
      return "更新期间您的 VPS 节点与本地代理连接不会中断";
  }
}

export const AppUpdateView: React.FC<AppUpdateViewProps> = ({
  stage,
  releaseInfo,
  progressPct,
  downloadedBytes,
  totalBytes,
  stageDetail,
  errorMsg,
  previewMode = false,
  onDragMouseDown,
  onMinimize,
  onInstall,
  onRetry,
  onDismissError,
}) => {
  const orbitalStatus = resolveOrbitalStatus(stage);
  const headline = resolveHeadline(stage);
  const currentTag = formatTagVersion(releaseInfo?.currentVersion ?? pkg.version) ?? `v${pkg.version}`;
  const targetTag = releaseInfo?.hasUpdate ? formatTagVersion(releaseInfo.latestVersion) : null;
  const subtitle = resolveSubtitle(stage, releaseInfo, stageDetail, errorMsg, currentTag);

  const isBusy = stage === "checking" || stage === "downloading" || stage === "installing";
  const isShimmering = isBusy || stage === "available";
  const isIndeterminate = stage === "checking" || (stage === "downloading" && totalBytes <= 0);
  const progressValue =
    stage === "downloading"
      ? Math.max(0, Math.min(1, progressPct / 100))
      : stage === "installing" || stage === "up-to-date"
        ? 1
        : 0;
  const transferText = formatTransferProgress(downloadedBytes, totalBytes);
  const progressCaption =
    stage === "checking"
      ? "正在核对版本…"
      : stage === "installing"
        ? "100%"
        : stage === "up-to-date"
          ? "已是最新"
          : totalBytes > 0
            ? `${Math.round(progressValue * 100)}%`
            : transferText ?? "正在连接…";

  const releaseUrl = releaseInfo?.releaseUrl || FALLBACK_RELEASES_URL;
  const ambientBg =
    orbitalStatus === "verifying" || orbitalStatus === "complete"
      ? "var(--update-ambient-verifying)"
      : orbitalStatus === "failed"
        ? "var(--update-ambient-failed)"
        : "var(--update-ambient-running)";

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onMinimize();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onMinimize]);

  const handleOpenReleasePage = () => {
    if (isTauriRuntime()) {
      void openUrl(releaseUrl);
      return;
    }
    window.open(releaseUrl, "_blank", "noopener,noreferrer");
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={headline}
      data-update-stage={stage}
      className="update-condense-in fixed inset-0 z-50 flex flex-col items-center justify-center overflow-hidden px-6 py-8 backdrop-blur-2xl"
      style={{ background: "var(--update-canvas-bg)" }}
    >
      {/* Ambient breathing radial glow */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 ${isBusy ? "update-ambient-glow" : ""}`}
        style={{ background: ambientBg }}
      />

      {/* Top safe drag bar & restrained dismiss / background action */}
      <div
        data-tauri-drag-region
        onMouseDown={onDragMouseDown}
        className="titlebar-drag absolute inset-x-0 top-0 flex items-center justify-between px-6 pt-5"
      >
        <div data-no-drag className="titlebar-nodrag flex items-center gap-2">
          {previewMode && (
            <span
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-medium"
              style={{
                background: "var(--update-surface-btn)",
                borderColor: "var(--update-surface-border)",
                color: "var(--update-label)",
              }}
            >
              <Sparkles className="h-3 w-3 text-sky-400" />
              更新页预览
            </span>
          )}
        </div>

        <div data-no-drag className="titlebar-nodrag flex items-center gap-2">
          {isBusy && !previewMode ? (
            <button
              type="button"
              onClick={onMinimize}
              title="收起更新页面，下载与安装将在后台继续"
              className="update-surface-btn inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium"
            >
              <Minimize2 className="h-3.5 w-3.5" />
              <span>后台继续</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onMinimize}
              aria-label={previewMode ? "退出预览" : "关闭更新视图"}
              title={previewMode ? "退出预览" : "关闭"}
              className="update-surface-btn inline-flex h-[30px] w-[30px] shrink-0 cursor-pointer items-center justify-center rounded-full"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Centered minimalist vertical composition */}
      <div className="relative flex w-full max-w-[420px] flex-col items-center text-center">
        <UpdateOrbitalSpinner size={56} status={orbitalStatus} />

        <h2 className="mt-7 text-[20px] font-semibold leading-snug tracking-[-0.015em]">
          <UpdateShimmerText active={isShimmering}>{headline}</UpdateShimmerText>
        </h2>

        <p
          className="mt-2.5 max-w-[368px] text-[13.5px] leading-relaxed"
          style={{
            color: stage === "error" ? "var(--update-ring-fail)" : "var(--update-label)",
          }}
        >
          {subtitle}
        </p>

        {targetTag && stage !== "up-to-date" && (
          <div
            className="font-mono-num mt-2 text-[12px] font-medium tracking-[0.01em]"
            style={{ color: "var(--update-subtle)" }}
          >
            {currentTag} → {targetTag}
          </div>
        )}

        {/* Shimmer meter bar for active / checking / up-to-date states */}
        {(stage === "checking" ||
          stage === "downloading" ||
          stage === "installing" ||
          stage === "up-to-date") && (
          <div className="mt-7 flex w-full max-w-[332px] flex-col items-center">
            <UpdateMeterBar
              value={progressValue}
              height={8}
              shimmer={isBusy}
              indeterminate={isIndeterminate}
              tone={stage === "installing" || stage === "up-to-date" ? "verify" : "progress"}
            />
            <div
              className="font-mono-num mt-3.5 text-[14.5px] font-medium"
              style={{ color: "var(--update-ink)" }}
            >
              {progressCaption}
            </div>
            {stage === "downloading" && totalBytes > 0 && transferText && (
              <div
                className="font-mono-num mt-1 text-[11.5px]"
                style={{ color: "var(--update-subtle)" }}
              >
                {transferText}
              </div>
            )}
          </div>
        )}

        {/* Direct auto-update CTA when opened in available state */}
        {stage === "available" && (
          <div className="mt-7">
            <button
              type="button"
              onClick={onInstall}
              className="update-primary-cta inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[10px] px-4 text-[13px] font-medium"
            >
              <ArrowDownToLine className="h-3.5 w-3.5" />
              <span>立即自动更新并重启</span>
            </button>
          </div>
        )}

        {/* Retry + dismiss actions on failure */}
        {stage === "error" && (
          <div className="mt-7 flex items-center gap-2.5">
            <button
              type="button"
              onClick={onRetry}
              className="update-primary-cta inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[10px] px-4 text-[13px] font-medium"
            >
              <RotateCw className="h-3.5 w-3.5" />
              <span>重试更新</span>
            </button>
            <button
              type="button"
              onClick={onDismissError}
              className="update-surface-btn inline-flex h-9 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-[10px] px-4 text-[13px] font-medium"
            >
              稍后再说
            </button>
          </div>
        )}

        {/* Restrained manual fallback link */}
        <button
          type="button"
          onClick={handleOpenReleasePage}
          title="在浏览器中打开 GitHub 发布页手动下载安装包"
          className="mt-6 inline-flex cursor-pointer items-center gap-1 text-[13px] font-medium underline underline-offset-4 transition-opacity hover:opacity-80"
          style={{ color: "var(--update-subtle)" }}
        >
          <span>手动下载最新版本</span>
          <ExternalLink className="h-3 w-3 opacity-75" />
        </button>
      </div>
    </div>
  );
};
