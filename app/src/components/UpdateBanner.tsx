import React from "react";
import { ArrowDownCircle, Loader2 } from "lucide-react";
import { formatTagVersion } from "../lib/updater";
import type { GitHubReleaseInfo } from "../types/telemetry";
import type { UpdateStage } from "../hooks/useUpdater";

interface UpdateBannerProps {
  stage: UpdateStage;
  releaseInfo: GitHubReleaseInfo | null;
  progressPct: number;
  totalBytes: number;
  onInstall: () => void;
  onOpenOverlay: () => void;
}

export const UpdateBanner: React.FC<UpdateBannerProps> = ({
  stage,
  releaseInfo,
  progressPct,
  totalBytes,
  onInstall,
  onOpenOverlay,
}) => {
  if (stage !== "available" && stage !== "downloading" && stage !== "installing") {
    return null;
  }

  const isBusy = stage === "downloading" || stage === "installing";
  const latestTag = formatTagVersion(releaseInfo?.latestVersion) ?? "新版本";

  return (
    <button
      type="button"
      onClick={isBusy ? onOpenOverlay : onInstall}
      title={
        isBusy
          ? "点击展开全屏更新进度"
          : "点击在应用内自动下载、校验签名并重启更新"
      }
      className={`titlebar-nodrag inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-[11.5px] font-medium transition ${
        stage === "downloading"
          ? "border-sky-500/35 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25"
          : "border-emerald-500/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
      }`}
    >
      {isBusy ? (
        <>
          <Loader2
            className={`h-3.5 w-3.5 shrink-0 animate-spin ${
              stage === "downloading" ? "text-sky-300" : "text-emerald-300"
            }`}
          />
          <span className="font-mono-num shrink-0 whitespace-nowrap">
            {stage === "installing"
              ? "安全安装中"
              : totalBytes > 0
                ? `更新中 ${progressPct}%`
                : "正在更新…"}
          </span>
        </>
      ) : (
        <>
          <ArrowDownCircle className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
          <span className="shrink-0 whitespace-nowrap">升级 {latestTag}</span>
        </>
      )}
    </button>
  );
};
