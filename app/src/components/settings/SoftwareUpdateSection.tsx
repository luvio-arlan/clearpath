import brandIcon from "../../../src-tauri/icons/128x128.png";
import type React from "react";
import { useState } from "react";
import { AlertTriangle, ArrowDownToLine, ArrowRight, ChevronDown, Copy, Check, ExternalLink, Maximize2, RefreshCw, ScrollText } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isTauriRuntime } from "../../lib/tauri";
import { copyText } from "../../lib/clipboard";
import { useTransientFlag } from "../../hooks/useTransientFlag";
import { FALLBACK_RELEASES_URL, formatByteSize, formatTagVersion, formatTransferProgress, formatTransferRate, installGuidance } from "../../lib/updater";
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
  "lg-glass-pill inline-flex h-[var(--control-md)] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--radius-control)] px-3 text-[12px] font-medium text-[var(--ink-primary)] disabled:cursor-default disabled:opacity-50";
const BTN_CTA =
  "lg-cta inline-flex h-[var(--control-md)] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--radius-control)] px-3.5 text-[12px] font-semibold";

interface TransferState {
  progressPct: number;
  downloadedBytes: number;
  totalBytes: number;
  bytesPerSec: number;
  stageDetail: string | null;
}

/** 主状态行：只说明当前发生了什么，允许换行；标题行已写明当前版本或「已是最新」时不再重复。 */
function stageHeadline(stage: UpdateStage, currentTag: string, hasNew: boolean, t: TransferState): string | null {
  if (stage === "downloading") {
    if (t.totalBytes > 0) return `正在下载更新 ${t.progressPct}%`;
    return t.stageDetail || "正在连接更新服务器…";
  }
  if (stage === "installing") return t.stageDetail || "正在校验 Ed25519 签名并安装，完成后自动重启";
  if (stage === "checking") return "正在检查新版本…";
  if (stage === "error") return "更新检查或安装未完成，请重试或手动下载";
  if (stage === "idle" && t.stageDetail) return t.stageDetail;
  return hasNew ? `当前版本 ${currentTag}` : null;
}

/** 次要行：下载速度与剩余时间独立成行，不和状态、版本混在一起截断。 */
function transferLine(stage: UpdateStage, t: TransferState): string | null {
  if (stage !== "downloading") return null;
  return (
    [formatTransferProgress(t.downloadedBytes, t.totalBytes), formatTransferRate(t.bytesPerSec, t.totalBytes - t.downloadedBytes)]
      .filter(Boolean)
      .join(" · ") || null
  );
}

function checkLabel(stage: UpdateStage, hasNew: boolean): string {
  if (stage === "checking") return "检查中…";
  if (hasNew || stage === "up-to-date") return "重新检测";
  return stage === "error" ? "重试检查" : "检查更新";
}

const UpdateTitle: React.FC<{ stage: UpdateStage; currentTag: string; latestTag: string | null; sizeText: string | null }> = ({
  stage,
  currentTag,
  latestTag,
  sizeText,
}) =>
  latestTag ? (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="text-[14px] font-semibold text-[var(--ink-primary)]">发现新版本 {latestTag}</span>
      <span className="font-mono-num inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-sky-500/12 px-2 text-[11.5px] font-medium text-sky-400">
        {currentTag}
        <ArrowRight className="h-3 w-3" />
        {latestTag}
      </span>
      {sizeText && <span className="font-mono-num shrink-0 text-[12px] text-[var(--ink-muted)]">{sizeText}</span>}
    </div>
  ) : (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[14px] font-semibold text-[var(--ink-primary)]">Clearpath</span>
      <span className="font-mono-num text-[12px] text-[var(--ink-secondary)]">{currentTag}</span>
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
  canInstall: boolean;
  onCheck: () => void;
  onOpenLog: () => void;
  onInstall: () => void;
  onOpenOverlay: () => void;
}> = ({ stage, hasNew, canInstall, onCheck, onOpenLog, onInstall, onOpenOverlay }) => {
  const busy = stage === "downloading" || stage === "installing";
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      {!busy && (
        <button type="button" onClick={onCheck} disabled={stage === "checking"} className={BTN_GLASS}>
          <RefreshCw className={`h-3.5 w-3.5 ${stage === "checking" ? "animate-spin" : ""}`} />
          {checkLabel(stage, hasNew)}
        </button>
      )}
      {stage === "available" && !canInstall ? (
        <button type="button" onClick={onOpenLog} className={BTN_CTA}>
          <ExternalLink className="h-3.5 w-3.5" />
          查看发布页
        </button>
      ) : (
        <button type="button" onClick={onOpenLog} title="在浏览器中查看 GitHub 完整更新日志与历史安装包" className={BTN_GLASS}>
          <ScrollText className="h-3.5 w-3.5" />
          完整日志
        </button>
      )}
      {busy && (
        <button type="button" onClick={onOpenOverlay} className={BTN_GLASS}>
          <Maximize2 className="h-3.5 w-3.5" />
          查看进度
        </button>
      )}
      {stage === "available" && canInstall && (
        <button type="button" onClick={onInstall} title="下载并校验签名后自动重启，订阅、线路与设置全部保留" className={BTN_CTA}>
          <ArrowDownToLine className="h-3.5 w-3.5" />
          立即更新
        </button>
      )}
    </div>
  );
};

const ERROR_PREVIEW = 64;

const UpdateError: React.FC<{ error: string; onManualDownload: () => void }> = ({ error, onManualDownload }) => {
  const [open, setOpen] = useState(false);
  const [copied, flashCopied] = useTransientFlag(1600, error);
  const long = error.length > ERROR_PREVIEW;
  return (
    <div className="flex items-start justify-between gap-3 rounded-[10px] bg-amber-500/10 px-3 py-2.5 text-[12px]">
      <span className="flex min-w-0 flex-1 items-start gap-2 text-[var(--state-warn)]">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span className={`min-w-0 leading-[17px] ${open ? "select-text break-all" : "break-words"}`}>
          {long && !open ? `${error.slice(0, ERROR_PREVIEW)}…` : error}
        </span>
      </span>
      <div className="flex shrink-0 items-center gap-1.5">
        {long && (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-md px-1.5 font-medium text-[var(--ink-secondary)] transition-colors hover:bg-hover hover:text-[var(--ink-primary)]"
          >
            {open ? "收起" : "展开"}
            <ChevronDown className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
        )}
        <button
          type="button"
          aria-label="复制错误详情"
          onClick={() => void copyText(error).then((ok) => ok && flashCopied())}
          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] transition-colors hover:bg-hover hover:text-[var(--ink-primary)]"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
        </button>
        <span role="status" className="sr-only">
          {copied ? "已复制错误详情" : ""}
        </span>
        <button
          type="button"
          onClick={onManualDownload}
          className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-md px-1.5 font-medium text-sky-400 hover:bg-hover"
        >
          手动下载
          <ExternalLink className="h-3 w-3" />
        </button>
      </div>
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
  const canInstall = releaseInfo?.updaterReady === true;
  const sizeText = formatByteSize(releaseInfo?.downloadSize ?? (totalBytes > 0 ? totalBytes : null));
  const releaseUrl = releaseInfo?.releaseUrl || FALLBACK_RELEASES_URL;
  const transfer = { progressPct, downloadedBytes, totalBytes, bytesPerSec, stageDetail };
  const headline = stageHeadline(stage, currentTag, hasNew, transfer);
  const transferText = transferLine(stage, transfer);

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
      <div className="ui-row flex flex-col gap-3 px-4 py-3.5">
        <div className="flex flex-wrap items-start gap-x-3.5 gap-y-2.5">
          {hasNew ? (
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[11px] bg-sky-500/14 text-sky-400">
              <ArrowDownToLine className="h-5 w-5" strokeWidth={2.2} />
            </span>
          ) : (
            <img src={brandIcon} alt="" className="h-11 w-11 shrink-0 rounded-[11px]" />
          )}

          <div className="min-w-[200px] flex-1">
            <UpdateTitle stage={stage} currentTag={currentTag} latestTag={hasNew ? latestTag : null} sizeText={sizeText} />
            {headline && (
              <p className={`mt-1 break-words text-[12.5px] leading-[18px] ${stage === "error" ? "text-[var(--state-warn)]" : "text-[var(--ink-secondary)]"}`}>
                {headline}
              </p>
            )}
            {/* 只播报阶段变化；进度与速率高频刷新，不进入 live 区。 */}
            <span role="status" className="sr-only">
              {stage === "downloading" ? "正在下载更新" : stage === "installing" ? "正在安装更新" : ""}
            </span>
            {transferText && <p className="font-mono-num mt-0.5 break-words text-[12px] leading-[17px] text-[var(--ink-muted)]">{transferText}</p>}
            {!busy && stage !== "error" && <p className="mt-0.5 text-[12px] leading-[17px] text-[var(--ink-muted)]">{installGuidance(hasNew, canInstall)}</p>}
          </div>

          <UpdateActions
            stage={stage}
            hasNew={hasNew}
            canInstall={canInstall}
            onCheck={onCheck}
            onOpenLog={openReleasePage}
            onInstall={onInstall}
            onOpenOverlay={onOpenOverlay}
          />
        </div>

        {busy && (
          <UpdateMeterBar
            value={stage === "downloading" ? progressPct / 100 : 1}
            height={4}
            indeterminate={stage === "downloading" && totalBytes <= 0}
            tone={stage === "installing" ? "verify" : "progress"}
          />
        )}

        {hasNew && <ReleaseNotesList raw={releaseInfo?.releaseNotes} maxVisible={4} />}

        {stage === "error" && error && <UpdateError error={error} onManualDownload={openReleasePage} />}
        {linkFailed && (
          <p role="status" className="text-[12px] text-[var(--state-error)]">
            无法打开更新页面，请检查默认浏览器后重试
          </p>
        )}
      </div>
      <FormRow title="自动检查更新" subtitle="启动时检查，之后每 6 小时一次">
        <Switch label="自动检查更新" checked={autoCheck} onChange={onToggleAutoCheck} />
      </FormRow>
    </FormSection>
  );
};
