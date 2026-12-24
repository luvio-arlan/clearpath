import type React from "react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { ArrowDownToLine, ExternalLink, Minimize2, RotateCw, Sparkles, X } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isTauriRuntime } from "../lib/tauri";
import { FALLBACK_RELEASES_URL, formatByteSize, formatTagVersion, formatTransferProgress, formatTransferRate, parseReleaseNotes } from "../lib/updater";
import { ReleaseNotesList } from "./ReleaseNotesList";
import type { GitHubReleaseInfo } from "../types/telemetry";
import type { UpdateStage } from "../hooks/useUpdater";
import { useModalFocus } from "./AnimatedModal";
import { UpdateMeterBar, UpdateOrbitalSpinner, type OrbitalSpinnerStatus } from "./UpdatePrimitives";
import pkg from "../../package.json";
import { reportError } from "../lib/report";

interface AppUpdateViewProps {
  stage: UpdateStage;
  releaseInfo: GitHubReleaseInfo | null;
  progressPct: number;
  downloadedBytes: number;
  totalBytes: number;
  bytesPerSec?: number;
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
      return "正在安装 Clearpath";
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
    case "available": {
      const lead = parseReleaseNotes(releaseInfo?.releaseNotes).lead;
      return lead ?? "下载并校验签名后自动重启，订阅、线路与设置全部保留";
    }
    case "error":
      return errorMsg || "自动更新未能完成，请重试或点击下方手动下载最新版本";
    default:
      return "更新期间您的 VPS 节点与本地代理连接不会中断";
  }
}

function resolveProgressCaption(stage: UpdateStage, totalBytes: number, progressValue: number, transferText: string | null): string {
  if (stage === "checking") return "正在核对版本…";
  if (stage === "installing") return "正在安装";
  if (stage === "up-to-date") return "已是最新";
  return totalBytes > 0 ? `${Math.round(progressValue * 100)}%` : (transferText ?? "正在连接…");
}

/**
 * 更新层覆盖整个应用：把根节点设为 inert，键盘与读屏软件都无法落到遮罩下方。
 * 必须用 layout effect 并先于 useModalFocus 调用：卸载时先解除 inert，焦点才能还给原入口。
 */
function useBackgroundInert(): void {
  const previousInert = useRef<boolean[]>([]);
  useLayoutEffect(() => {
    const root = document.getElementById("root") ?? document.body;
    const targets = Array.from(root.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el.getAttribute("data-update-root") !== "true");
    previousInert.current = targets.map((el) => el.hasAttribute("inert"));
    for (const el of targets) el.setAttribute("inert", "");
    return () => {
      targets.forEach((el, i) => {
        if (!previousInert.current[i]) el.removeAttribute("inert");
      });
    };
  }, []);
}

export const AppUpdateView: React.FC<AppUpdateViewProps> = ({
  stage,
  releaseInfo,
  progressPct,
  downloadedBytes,
  totalBytes,
  bytesPerSec = 0,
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
  const isIndeterminate = stage === "checking" || (stage === "downloading" && totalBytes <= 0);
  const progressValue = stage === "downloading" ? Math.max(0, Math.min(1, progressPct / 100)) : stage === "installing" || stage === "up-to-date" ? 1 : 0;
  const transferText = formatTransferProgress(downloadedBytes, totalBytes);
  const rateText = formatTransferRate(bytesPerSec, totalBytes - downloadedBytes);
  const sizeText = formatByteSize(releaseInfo?.downloadSize);
  const progressCaption = resolveProgressCaption(stage, totalBytes, progressValue, transferText);

  const releaseUrl = releaseInfo?.releaseUrl || FALLBACK_RELEASES_URL;
  const ambientBg =
    orbitalStatus === "verifying" || orbitalStatus === "complete"
      ? "var(--update-ambient-verifying)"
      : orbitalStatus === "failed"
        ? "var(--update-ambient-failed)"
        : "var(--update-ambient-running)";

  const panelRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const minimizeRef = useRef<HTMLButtonElement>(null);
  const hasPrimaryAction = stage === "available" || stage === "error";
  useBackgroundInert();
  // 初始焦点落在首要安全操作（发现新版本 / 重试），其余阶段落在标题，避免误触“后台继续”。
  useModalFocus({
    active: true,
    panelRef,
    initialFocusRef: hasPrimaryAction ? primaryRef : headingRef,
    onEscape: onMinimize,
    respectOpenPopover: false,
  });
  // 阶段切换后如果原焦点所在按钮被卸载，把焦点拉回主要操作或标题。
  // biome-ignore lint/correctness/useExhaustiveDependencies: stage 变化即需复查焦点落点
  useEffect(() => {
    if (document.activeElement && document.activeElement !== document.body && panelRef.current?.contains(document.activeElement)) return;
    const target = hasPrimaryAction ? primaryRef.current : minimizeRef.current;
    (target ?? headingRef.current)?.focus({ preventScroll: true });
  }, [stage, hasPrimaryAction]);

  const handleOpenReleasePage = () => {
    try {
      const url = new URL(releaseUrl);
      if (!releaseUrl.startsWith("https://") || url.username || url.password) return;
      if (isTauriRuntime()) {
        void openUrl(url.href).catch(reportError("update.open-release"));
        return;
      }
      window.open(url.href, "_blank", "noopener,noreferrer");
    } catch (err) {
      reportError("update.open-release")(err);
    }
  };

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-update-heading"
      aria-describedby="app-update-subtitle"
      data-update-root="true"
      data-update-stage={stage}
      tabIndex={-1}
      className="update-condense-in fixed inset-0 z-50 flex flex-col items-center justify-center overflow-hidden px-6 py-8 outline-none backdrop-blur-2xl"
      style={{ background: "var(--update-canvas-bg)" }}
    >
      <div aria-hidden="true" className="pointer-events-none absolute inset-0" style={{ background: ambientBg }} />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 top-1/3"
        style={{ background: "var(--update-ambient-fade, transparent)" }}
      />

      {/* 阶段变化单独播报一次，下载速率等高频刷新不进入 live 区。 */}
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {headline}
      </div>

      {/* biome-ignore lint/a11y/noStaticElementInteractions: 窗口拖拽区只响应鼠标，键盘没有对应操作 */}
      <div data-tauri-drag-region onMouseDown={onDragMouseDown} className="titlebar-drag absolute inset-x-0 top-0 flex items-center justify-between px-6 pt-5">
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
              <Sparkles className="h-3 w-3" style={{ color: "var(--update-ring-head)" }} aria-hidden />
              更新页预览
            </span>
          )}
        </div>

        <div data-no-drag className="titlebar-nodrag flex items-center gap-2">
          {isBusy && !previewMode ? (
            <button
              ref={minimizeRef}
              type="button"
              onClick={onMinimize}
              title="收起更新页面，下载与安装会在后台继续"
              className="update-surface-btn inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium"
            >
              <Minimize2 className="h-3.5 w-3.5" aria-hidden />
              <span>后台继续</span>
            </button>
          ) : (
            <button
              ref={minimizeRef}
              type="button"
              onClick={onMinimize}
              aria-label={previewMode ? "退出预览" : "关闭更新视图"}
              title={previewMode ? "退出预览" : "关闭"}
              className="update-surface-btn inline-flex h-[30px] w-[30px] shrink-0 cursor-pointer items-center justify-center rounded-full"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          )}
        </div>
      </div>

      <div
        className="relative flex w-full max-w-[460px] flex-col items-center rounded-2xl px-6 py-7 text-center"
        style={{ background: "var(--update-canvas-card, transparent)" }}
      >
        <UpdateOrbitalSpinner size={56} status={orbitalStatus} />

        <h2
          ref={headingRef}
          id="app-update-heading"
          tabIndex={-1}
          className="mt-6 text-[20px] font-semibold leading-snug tracking-[-0.015em] text-[var(--update-ink)] outline-none"
        >
          {headline}
        </h2>

        <p
          id="app-update-subtitle"
          className="mt-2.5 max-w-[368px] text-[13px] leading-[20px]"
          style={{
            color: stage === "error" ? "var(--update-ring-fail)" : "var(--update-label)",
          }}
        >
          {subtitle}
        </p>

        {targetTag && stage !== "up-to-date" && (
          <div className="font-mono-num mt-2 text-[12px] font-medium tracking-[0.01em]" style={{ color: "var(--update-subtle)" }}>
            {currentTag} → {targetTag}
            {stage === "available" && sizeText ? ` · ${sizeText}` : ""}
          </div>
        )}

        {(stage === "checking" || stage === "downloading" || stage === "installing" || stage === "up-to-date") && (
          <div className="mt-6 flex w-full max-w-[332px] flex-col items-center">
            <UpdateMeterBar
              value={progressValue}
              height={8}
              indeterminate={isIndeterminate}
              tone={stage === "installing" || stage === "up-to-date" ? "verify" : "progress"}
              aria-label={stage === "downloading" ? "下载进度" : stage === "installing" ? "安装进度" : "检查更新进度"}
            />
            <div className="font-mono-num mt-3 text-[14px] font-medium" style={{ color: "var(--update-ink)" }}>
              {progressCaption}
            </div>
            {stage === "downloading" && totalBytes > 0 && transferText && (
              <div className="font-mono-num mt-1 text-[12px]" style={{ color: "var(--update-subtle)" }}>
                {rateText ? `${transferText} · ${rateText}` : transferText}
              </div>
            )}
          </div>
        )}

        {stage === "available" && (
          <ReleaseNotesList raw={releaseInfo?.releaseNotes} variant="overlay" maxVisible={3} className="mt-5 max-h-[38vh] w-full overflow-y-auto" />
        )}

        {stage === "available" && (
          <div className="mt-5">
            <button
              ref={primaryRef}
              type="button"
              onClick={onInstall}
              className="update-primary-cta inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--radius-control)] px-4 text-[13px] font-medium"
            >
              <ArrowDownToLine className="h-3.5 w-3.5" aria-hidden />
              <span>立即自动更新并重启</span>
            </button>
          </div>
        )}

        {stage === "error" && (
          <div className="mt-6 flex items-center gap-2.5">
            <button
              ref={primaryRef}
              type="button"
              onClick={onRetry}
              className="update-primary-cta inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--radius-control)] px-4 text-[13px] font-medium"
            >
              <RotateCw className="h-3.5 w-3.5" aria-hidden />
              <span>重试更新</span>
            </button>
            <button
              type="button"
              onClick={onDismissError}
              className="update-surface-btn inline-flex h-9 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-[var(--radius-control)] px-4 text-[13px] font-medium"
            >
              稍后再说
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={handleOpenReleasePage}
          title="在浏览器中打开 GitHub 发布页手动下载安装包"
          className="mt-5 inline-flex cursor-pointer items-center gap-1 text-[13px] font-medium underline underline-offset-4 transition-opacity duration-[var(--motion-hover)] hover:opacity-80"
          style={{ color: "var(--update-subtle)" }}
        >
          <span>手动下载最新版本</span>
          <ExternalLink className="h-3 w-3 opacity-75" aria-hidden />
        </button>
      </div>
    </div>,
    document.body,
  );
};
