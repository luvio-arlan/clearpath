import type React from "react";
import { AlertTriangle, ArrowDownCircle, Loader2 } from "lucide-react";
import { formatTagVersion } from "../lib/updater";
import type { GitHubReleaseInfo } from "../types/telemetry";
import type { UpdateStage } from "../hooks/useUpdater";

interface UpdateBannerProps {
  stage: UpdateStage;
  releaseInfo: GitHubReleaseInfo | null;
  progressPct: number;
  totalBytes: number;
  onOpenOverlay: () => void;
}

export const UpdateBanner: React.FC<UpdateBannerProps> = ({ stage, releaseInfo, progressPct, totalBytes, onOpenOverlay }) => {
  if (stage !== "available" && stage !== "downloading" && stage !== "installing" && stage !== "error") {
    return null;
  }

  if (stage === "error") {
    return (
      <button
        type="button"
        onClick={onOpenOverlay}
        className="inline-flex h-8 items-center gap-1.5 rounded-full bg-fill px-3 text-[12px] font-medium text-[var(--state-warn)] hover:bg-hover"
      >
        <AlertTriangle aria-hidden size={14} />
        更新未完成
      </button>
    );
  }
  const isBusy = stage === "downloading" || stage === "installing";
  const latestTag = formatTagVersion(releaseInfo?.latestVersion) ?? "新版本";
  const pct = Math.max(0, Math.min(100, Math.round(progressPct)));
  const label = stage === "installing" ? "正在安装" : stage === "downloading" ? (totalBytes > 0 ? `正在下载 ${pct}%` : "正在更新…") : `查看更新 ${latestTag}`;
  const title = stage === "installing" ? "点击查看安装进度" : stage === "downloading" ? "点击展开全屏更新进度" : "查看本次更新内容与安装方式";

  return (
    <button
      type="button"
      onClick={onOpenOverlay}
      title={title}
      aria-label={stage === "available" ? `查看更新 ${latestTag} 的内容` : label}
      className="titlebar-nodrag inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-hairline bg-fill px-3 text-[12px] font-medium text-zinc-200 transition-colors hover:bg-hover"
    >
      {isBusy ? (
        <>
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-zinc-400" />
          <span className="font-mono-num shrink-0 whitespace-nowrap text-zinc-200">{label}</span>
        </>
      ) : (
        <>
          <ArrowDownCircle className="h-3.5 w-3.5 shrink-0 text-[var(--state-ok)]" />
          <span className="shrink-0 whitespace-nowrap text-zinc-200">{label}</span>
        </>
      )}
    </button>
  );
};
