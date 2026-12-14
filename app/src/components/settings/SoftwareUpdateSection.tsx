import brandIcon from "../../../src-tauri/icons/128x128.png";
import type React from "react";
import { useState } from "react";
import { AlertTriangle, ArrowDownToLine, ArrowRight, ExternalLink, Maximize2, RefreshCw, ScrollText } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isTauriRuntime } from "../../lib/tauri";
import { FALLBACK_RELEASES_URL, formatByteSize, formatTagVersion, formatTransferProgress, formatTransferRate } from "../../lib/updater";
import { UpdateMeterBar } from "../UpdatePrimitives";
import { ReleaseNotesList } from "../ReleaseNotesList";
import { FormRow, FormSection, Switch } from "../ui/Controls";
import type { GitHubReleaseInfo } from "../../types/telemetry";
import type { UpdateStage } from "../../hooks/useUpdater";
import pkg from "../../../package.json";

interface SoftwareUpdateSectionProps {
  stage: UpdateStage;
  releaseInfo: GitHubReleaseInfo | null;
  progressPct: number;
  downloadedBytes: number;
  totalBytes: number;
  bytesPerSec: number;
  stageDetail: string | null;
  error: string | null;
  autoCheck: boolean;
  onToggleAutoCheck: (next: boolean) => void;
  onCheck: () => void;
  onInstall: () => void;
  onOpenOverlay: () => void;
}

const BTN_GLASS =
  "lg-glass-pill inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] font-medium text-zinc-100 disabled:cursor-default disabled:opacity-50";
const BTN_CTA = "lg-cta inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-semibold";

interface TransferState {
  progressPct: number;
  downloadedBytes: number;
  totalBytes: number;
  bytesPerSec: number;
  stageDetail: string | null;
}

/** 卡片副标题：下载中显示「进度 · 已下载 / 总量 · 速度 · 剩余」，其他阶段显示状态说明。 */
function describeStatus(stage: UpdateStage, currentTag: string, t: TransferState): string {
  if (stage === "downloading") {
    const head = t.totalBytes > 0 ? `正在下载 ${t.progressPct}%` : t.stageDetail || "正在连接更新服务器…";
    return [head, formatTransferProgress(t.downloadedBytes, t.totalBytes), formatTransferRate(t.bytesPerSec, t.totalBytes - t.downloadedBytes)]
      .filter(Boolean)
      .join(" · ");
  }
  if (stage === "installing") return t.stageDetail || "正在校验签名并安装，完成后自动重启…";
  if (stage === "checking") return "正在核对官方签名发布清单…";
  if (stage === "up-to-date") return `${currentTag} 已是最新版本`;
  if (stage === "idle" && t.stageDetail) return `当前版本 ${currentTag} · ${t.stageDetail}`;
  return `当前版本 ${currentTag} · 安装更新后自动重启，数据与设置全部保留`;
}

function checkLabel(stage: UpdateStage, hasNew: boolean): string {
  if (stage === "checking") return "检查中…";
  if (hasNew || stage === "up-to-date") return "重新检测";
  return stage === "error" ? "重试" : "检查更新";
}

const UpdateTitle: React.FC<{ stage: UpdateStage; currentTag: string; latestTag: string | null; sizeText: string | null }> = ({
  stage,
  currentTag,
  latestTag,
  sizeText,
}) =>
  latestTag ? (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[15px] font-semibold text-zinc-100">发现新版本 {latestTag}</span>
      <span className="font-mono-num inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-sky-500/12 px-2 text-[11.5px] font-medium text-sky-400">
        {currentTag}
        <ArrowRight className="h-3 w-3" />
        {latestTag}
      </span>
      {sizeText && <span className="font-mono-num shrink-0 text-[12px] text-zinc-500">{sizeText}</span>}
    </div>
  ) : (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[14px] font-semibold text-zinc-100">Clearpath</span>
      <span className="font-mono-num text-[12px] text-zinc-400">{currentTag}</span>
      {stage === "up-to-date" && (
        <span className="inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-full bg-emerald-500/14 px-2 text-[11px] font-medium text-emerald-400">
          已是最新
        </span>
      )}
    </div>
  );

const UpdateActions: React.FC<{
  stage: UpdateStage;
  hasNew: boolean;
  onCheck: () => void;
  onOpenLog: () => void;
  onInstall: () => void;
  onOpenOverlay: () => void;
}> = ({ stage, hasNew, onCheck, onOpenLog, onInstall, onOpenOverlay }) => {
  const busy = stage === "downloading" || stage === "installing";
  return (
    <div className="ml-auto flex shrink-0 items-center gap-2">
      {!busy && (
        <button type="button" onClick={onCheck} disabled={stage === "checking"} className={BTN_GLASS}>
          <RefreshCw className={`h-3.5 w-3.5 ${stage === "checking" ? "animate-spin" : ""}`} />
          {checkLabel(stage, hasNew)}
        </button>
      )}
      <button type="button" onClick={onOpenLog} title="在浏览器中查看 GitHub 完整更新日志与历史安装包" className={BTN_GLASS}>
        <ScrollText className="h-3.5 w-3.5" />
        完整日志
      </button>
      {busy && (
        <button type="button" onClick={onOpenOverlay} className={BTN_GLASS}>
          <Maximize2 className="h-3.5 w-3.5" />
          查看进度
        </button>
      )}
      {stage === "available" && (
        <button type="button" onClick={onInstall} title="下载并校验签名后自动重启" className={BTN_CTA}>
          <ArrowDownToLine className="h-3.5 w-3.5" />
          立即更新
        </button>
      )}
    </div>
  );
};

export const SoftwareUpdateSection: React.FC<SoftwareUpdateSectionProps> = ({
  stage,
  releaseInfo,
  progressPct,
  downloadedBytes,
  totalBytes,
  bytesPerSec,
  stageDetail,
  error,
  autoCheck,
  onToggleAutoCheck,
  onCheck,
  onInstall,
  onOpenOverlay,
}) => {
  const [linkFailed, setLinkFailed] = useState(false);
  const currentTag = formatTagVersion(releaseInfo?.currentVersion ?? pkg.version) ?? `v${pkg.version}`;
  const latestTag = releaseInfo?.hasUpdate ? formatTagVersion(releaseInfo.latestVersion) : null;
  const hasNew = Boolean(latestTag) && (stage === "available" || stage === "downloading" || stage === "installing");
  const busy = stage === "downloading" || stage === "installing";
  const sizeText = formatByteSize(releaseInfo?.downloadSize ?? (totalBytes > 0 ? totalBytes : null));
  const releaseUrl = releaseInfo?.releaseUrl || FALLBACK_RELEASES_URL;

  const openReleasePage = async () => {
    setLinkFailed(false);
    try {
      const url = new URL(releaseUrl);
      if (!releaseUrl.startsWith("https://") || url.username || url.password) {
        setLinkFailed(true);
        return;
      }
      if (isTauriRuntime()) await openUrl(url.href);
      else window.open(url.href, "_blank", "noopener,noreferrer");
    } catch {
      setLinkFailed(true);
    }
  };

  return (
    <FormSection title="软件更新">
      <div className="ui-row flex flex-col gap-3 px-3.5 py-3.5">
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5">
          {hasNew ? (
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[11px] bg-sky-500/14 text-sky-400">
              <ArrowDownToLine className="h-5 w-5" strokeWidth={2.2} />
            </span>
          ) : (
            <img src={brandIcon} alt="" className="h-11 w-11 shrink-0 rounded-[11px] shadow-sm" />
          )}

          <div className="min-w-[200px] flex-1">
            <UpdateTitle stage={stage} currentTag={currentTag} latestTag={hasNew ? latestTag : null} sizeText={sizeText} />
            <p className="font-mono-num mt-0.5 truncate text-[12px] text-zinc-500" role={busy ? "status" : undefined}>
              {describeStatus(stage, currentTag, { progressPct, downloadedBytes, totalBytes, bytesPerSec, stageDetail })}
            </p>
          </div>

          <UpdateActions stage={stage} hasNew={hasNew} onCheck={onCheck} onOpenLog={openReleasePage} onInstall={onInstall} onOpenOverlay={onOpenOverlay} />
        </div>

        {busy && (
          <UpdateMeterBar
            value={stage === "downloading" ? progressPct / 100 : 1}
            height={4}
            shimmer
            indeterminate={stage === "downloading" && totalBytes <= 0}
            tone={stage === "installing" ? "verify" : "progress"}
          />
        )}

        {hasNew && <ReleaseNotesList raw={releaseInfo?.releaseNotes} maxVisible={4} />}

        {stage === "error" && error && (
          <div className="flex items-center justify-between gap-3 rounded-[10px] bg-amber-500/12 px-3 py-2 text-[12px]">
            <span className="flex min-w-0 items-center gap-2 text-amber-400">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{error}</span>
            </span>
            <button
              type="button"
              onClick={openReleasePage}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap font-medium text-sky-400 hover:opacity-80"
            >
              手动下载
              <ExternalLink className="h-3 w-3" />
            </button>
          </div>
        )}
        {linkFailed && (
          <p role="status" className="text-[12px] text-rose-400">
            无法打开更新页面
          </p>
        )}
      </div>
      <FormRow title="自动检查更新" subtitle="启动时检查，之后每 6 小时一次">
        <Switch label="自动检查更新" checked={autoCheck} onChange={onToggleAutoCheck} />
      </FormRow>
    </FormSection>
  );
};
