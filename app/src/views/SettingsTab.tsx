import React, { useState } from "react";
import {
  AlertTriangle,
  ChevronRight,
  Download,
  ExternalLink,
  FolderSync,
  KeyRound,
  Maximize2,
  Palette,
  PanelTop,
  Play,
  Power,
  Radar,
  RefreshCw,
  Volume2,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isTauriRuntime } from "../lib/tauri";
import { playCue, setSoundsEnabled, soundsEnabled } from "../lib/sound";
import { isWindowsPlatform } from "../lib/platform";
import {
  FALLBACK_RELEASES_URL,
  formatTagVersion,
  summarizeReleaseNotes,
} from "../lib/updater";
import { UpdateMeterBar } from "../components/UpdatePrimitives";
import { GlassTransparencyControl } from "../components/GlassTransparencyControl";
import { EngineServiceSection } from "../components/engine/EngineServiceSection";
import { FormRow, FormSection, IconTile, SegmentedControl, Switch } from "../components/ui/Controls";
import { AiBridgeModal } from "../components/AiBridgePanel";
import { BackupSection } from "../components/settings/BackupSection";
import { ShortcutSection } from "../components/settings/ShortcutSection";
import type {
  AppSettings,
  AppSettingsPatch,
  GitHubReleaseInfo,
  IpIntelKeysPatch,
  IpIntelKeysStatus,
  PlatformInfo,
} from "../types/telemetry";
import type { UpdateStage } from "../hooks/useUpdater";
import pkg from "../../package.json";

interface SettingsTabProps {
  platformInfo: PlatformInfo;
  settings: AppSettings | null;
  intelKeysStatus: IpIntelKeysStatus;
  onSaveSettings: (patch: AppSettingsPatch) => Promise<void>;
  onSaveIntelKeys: (patch: IpIntelKeysPatch) => Promise<boolean>;
  updateStage: UpdateStage;
  releaseInfo: GitHubReleaseInfo | null;
  progressPct: number;
  totalBytes: number;
  stageDetail: string | null;
  updateError: string | null;
  onCheckUpdate: () => void;
  onInstallUpdate: () => void;
  onOpenUpdateOverlay: () => void;
  onToast: (msg: string) => void;
}

export const SettingsTab: React.FC<SettingsTabProps> = ({
  platformInfo,
  settings,
  intelKeysStatus,
  onSaveSettings,
  onSaveIntelKeys,
  updateStage,
  releaseInfo,
  progressPct,
  totalBytes,
  stageDetail,
  updateError,
  onCheckUpdate,
  onInstallUpdate,
  onOpenUpdateOverlay,
  onToast,
}) => {
  const [abuseKeyInput, setAbuseKeyInput] = useState("");
  const [ipqsKeyInput, setIpqsKeyInput] = useState("");
  const [releaseLinkFailed, setReleaseLinkFailed] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [sounds, setSounds] = useState(soundsEnabled);
  const [savingKey, setSavingKey] = useState<"abuseipdb" | "ipqs" | null>(null);

  if (!settings) return null;

  const dailyIpCareEnabled = settings.ipCareDailyCheck ?? true;
  const currentTag = formatTagVersion(releaseInfo?.currentVersion ?? pkg.version) ?? `v${pkg.version}`;
  const latestTag = releaseInfo?.hasUpdate ? formatTagVersion(releaseInfo.latestVersion) : null;
  const isUpdateActive =
    updateStage === "available" || updateStage === "downloading" || updateStage === "installing";
  const isUpdateBusy = updateStage === "downloading" || updateStage === "installing";
  const releaseNotesSummary = summarizeReleaseNotes(releaseInfo?.releaseNotes, 84);
  const releasePageUrl = releaseInfo?.releaseUrl || FALLBACK_RELEASES_URL;

  const openReleasePage = async () => {
    setReleaseLinkFailed(false);
    try {
      const url = new URL(releasePageUrl);
      if (!releasePageUrl.startsWith("https://") || url.username || url.password) {
        setReleaseLinkFailed(true);
        return;
      }
      if (isTauriRuntime()) await openUrl(url.href);
      else window.open(url.href, "_blank", "noopener,noreferrer");
    } catch {
      setReleaseLinkFailed(true);
    }
  };

  const saveKey = async (which: "abuseipdb" | "ipqs", raw: string) => {
    const value = raw.trim();
    setSavingKey(which);
    try {
      const ok = await onSaveIntelKeys(which === "abuseipdb" ? { abuseipdbKey: value } : { ipqsKey: value });
      if (ok) (which === "abuseipdb" ? setAbuseKeyInput : setIpqsKeyInput)("");
    } finally {
      setSavingKey(null);
    }
  };

  const updateStatus =
    updateStage === "checking"
      ? { label: "检查中", cls: "bg-fill text-zinc-300" }
      : updateStage === "up-to-date"
        ? { label: "已是最新", cls: "bg-emerald-500/14 text-emerald-400" }
        : isUpdateActive && latestTag
          ? { label: `新版本 ${latestTag}`, cls: "bg-emerald-500/14 text-emerald-400" }
          : null;

  const intelKeys = [
    { id: "abuseipdb" as const, name: "AbuseIPDB", configured: intelKeysStatus.abuseipdbConfigured, input: abuseKeyInput, setInput: setAbuseKeyInput },
    { id: "ipqs" as const, name: "IPQS", configured: intelKeysStatus.ipqsConfigured, input: ipqsKeyInput, setInput: setIpqsKeyInput },
  ];

  return (
    <div className="mx-auto max-w-[760px] space-y-6 pb-4 pt-1">
      <FormSection title="软件更新">
        <div className="ui-row px-3.5 py-3.5">
          <div className="flex items-center gap-3.5">
            <img src="/brand-icon.png" alt="" className="h-11 w-11 shrink-0 rounded-[11px] shadow-sm" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[14px] font-semibold text-zinc-100">Clearpath</span>
                <span className="font-mono-num text-[12px] text-zinc-400">
                  {isUpdateActive && latestTag ? `${currentTag} → ${latestTag}` : currentTag}
                </span>
                {updateStatus && (
                  <span className={`inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-full px-2 text-[11px] font-medium ${updateStatus.cls}`}>
                    {updateStatus.label}
                  </span>
                )}
              </div>
              <p
                className="mt-0.5 truncate text-[12px] text-zinc-500"
                title={isUpdateActive && releaseInfo?.releaseNotes ? releaseInfo.releaseNotes : undefined}
              >
                {updateStage === "downloading"
                  ? totalBytes > 0
                    ? `正在后台下载安装包… ${progressPct}%`
                    : stageDetail || "正在连接更新服务器并下载安装包…"
                  : updateStage === "installing"
                    ? stageDetail || "正在校验 Ed25519 签名并准备自动重启…"
                    : isUpdateActive
                      ? releaseNotesSummary
                      : "应用内 Ed25519 验签，自动重启完成更新"}
              </p>
              <button
                type="button"
                onClick={openReleasePage}
                title="在浏览器中查看 GitHub 更新日志与历史安装包"
                className="mt-1 inline-flex cursor-pointer items-center gap-1 text-[12px] text-sky-400 transition hover:opacity-80"
              >
                更新日志
                <ExternalLink className="h-3 w-3" />
              </button>
              {releaseLinkFailed && <p role="status" className="text-[12px] text-rose-400">无法打开更新页面</p>}
            </div>

            {isUpdateBusy ? (
              <button
                type="button"
                onClick={onOpenUpdateOverlay}
                className="lg-glass-pill inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] font-medium text-zinc-100"
              >
                <Maximize2 className="h-3.5 w-3.5" />
                查看进度
              </button>
            ) : updateStage === "available" ? (
              <button
                type="button"
                onClick={onInstallUpdate}
                className="lg-cta inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium"
              >
                <Download className="h-3.5 w-3.5" />
                立即更新
              </button>
            ) : (
              <button
                type="button"
                onClick={onCheckUpdate}
                disabled={updateStage === "checking"}
                className="lg-glass-pill inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] font-medium text-zinc-100 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${updateStage === "checking" ? "animate-spin" : ""}`} />
                {updateStage === "checking" ? "检查中…" : updateStage === "error" ? "重试" : "检查更新"}
              </button>
            )}
          </div>

          {isUpdateBusy && (
            <button
              type="button"
              onClick={onOpenUpdateOverlay}
              aria-label="展开全屏更新视图"
              title="点击展开全屏更新视图"
              className="mt-3 block w-full cursor-pointer pl-[58px] text-left"
            >
              <UpdateMeterBar
                value={updateStage === "downloading" ? progressPct / 100 : 1}
                height={4}
                shimmer
                indeterminate={updateStage === "downloading" && totalBytes <= 0}
                tone={updateStage === "installing" ? "verify" : "progress"}
              />
            </button>
          )}

          {updateStage === "error" && updateError && (
            <div className="ml-[58px] mt-3 flex items-center justify-between gap-3 rounded-[10px] bg-amber-500/12 px-3 py-2 text-[12px]">
              <span className="flex min-w-0 items-center gap-2 text-amber-400">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{updateError}</span>
              </span>
              <button
                type="button"
                onClick={openReleasePage}
                className="shrink-0 cursor-pointer whitespace-nowrap font-medium text-sky-400 hover:opacity-80"
              >
                手动下载
              </button>
            </div>
          )}
        </div>
        <FormRow title="自动检查更新" subtitle="启动时及每 6 小时静默检测">
          <Switch
            label="自动检查更新"
            checked={settings.autoCheckUpdates}
            onChange={(autoCheckUpdates) => onSaveSettings({ autoCheckUpdates })}
          />
        </FormRow>
      </FormSection>

      <FormSection title="外观">
        <FormRow title="外观主题" icon={<IconTile tone="bg-indigo-500"><Palette className="h-[15px] w-[15px]" /></IconTile>}>
          <SegmentedControl
            label="外观主题"
            size="sm"
            value={settings.theme === "obsidian" ? "obsidian" : "titanium"}
            options={[
              { id: "titanium", label: "简洁白" },
              { id: "obsidian", label: "曜石黑" },
            ]}
            onChange={(theme) => onSaveSettings({ theme })}
          />
        </FormRow>
        <FormRow
          title="界面音效"
          subtitle="点击与开关时的轻脆玻璃声"
          icon={<IconTile tone="bg-sky-500"><Volume2 className="h-[15px] w-[15px]" /></IconTile>}
        >
          <Switch
            label="界面音效"
            checked={sounds}
            onChange={(on) => {
              setSoundsEnabled(on);
              setSounds(on);
              if (on) playCue("success");
            }}
          />
        </FormRow>
        <GlassTransparencyControl
          value={settings.glassTransparency}
          onCommit={(glassTransparency) => onSaveSettings({ glassTransparency })}
        />
        {platformInfo.supportsTrayTitle && (
          <FormRow title="状态栏显示" icon={<IconTile tone="bg-zinc-500"><PanelTop className="h-[15px] w-[15px]" /></IconTile>}>
            <SegmentedControl
              label="状态栏显示"
              size="sm"
              value={settings.trayDisplay}
              options={[
                { id: "speed-rtt", label: "网速+延迟" },
                { id: "rtt-only", label: "仅延迟" },
                { id: "dot-only", label: "极简图标" },
              ]}
              onChange={(trayDisplay) => onSaveSettings({ trayDisplay })}
            />
          </FormRow>
        )}
      </FormSection>

      <FormSection title="通用">
        <FormRow title="登录时启动" icon={<IconTile tone="bg-emerald-500"><Power className="h-[15px] w-[15px]" /></IconTile>}>
          <Switch
            label="登录时启动"
            checked={settings.launchAtLogin}
            onChange={(launchAtLogin) => onSaveSettings({ launchAtLogin })}
          />
        </FormRow>
        <FormRow
          title="演示模式"
          subtitle="使用内置示例数据预览全部界面"
          icon={<IconTile tone="bg-amber-500"><Play className="h-[14px] w-[14px]" /></IconTile>}
        >
          <Switch label="演示模式" checked={settings.demoMode} onChange={(demoMode) => onSaveSettings({ demoMode })} />
        </FormRow>
      </FormSection>

      <EngineServiceSection os={platformInfo.os} settings={settings} onSaveSettings={onSaveSettings} />

      <ShortcutSection
        enabled={Boolean(settings.globalShortcuts)}
        mac={platformInfo.os === "macos"}
        onChange={(globalShortcuts) => void onSaveSettings({ globalShortcuts })}
      />

      <BackupSection onToast={onToast} />

      <FormSection
        title="IP 养护与情报源"
        footer={
          <>
            Key 仅存于本地{" "}
            <code className="font-code text-zinc-400">
              {isWindowsPlatform(platformInfo) ? "%USERPROFILE%\\.config\\clearpath\\intel_keys.json" : "~/.config/clearpath/intel_keys.json"}
            </code>
            ，仅当前用户可读；不填也可正常使用。
          </>
        }
      >
        <FormRow
          title="每日后台巡检 IP"
          icon={<IconTile tone="bg-emerald-500"><Radar className="h-[15px] w-[15px]" /></IconTile>}
        >
          <Switch
            label="每日后台巡检 IP"
            checked={dailyIpCareEnabled}
            onChange={(ipCareDailyCheck) => onSaveSettings({ ipCareDailyCheck })}
          />
        </FormRow>
        {intelKeys.map((key) => (
          <FormRow
            key={key.id}
            title={`${key.name} API Key`}
            subtitle={key.configured ? "已配置" : "可选 · 未配置"}
            icon={<IconTile tone="bg-zinc-500"><KeyRound className="h-[14px] w-[14px]" /></IconTile>}
          >
            <input
              type="password"
              aria-label={`${key.name} API Key`}
              disabled={savingKey !== null}
              value={key.input}
              onChange={(e) => key.setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && key.input.trim()) void saveKey(key.id, key.input);
              }}
              placeholder={key.configured ? "输入新 Key 覆盖" : "粘贴 Key"}
              className="ui-field w-[200px] font-code text-[12px]"
            />
            <button
              type="button"
              onClick={() => saveKey(key.id, key.input)}
              disabled={savingKey !== null || !key.input.trim()}
              className="lg-cta h-7 shrink-0 whitespace-nowrap rounded-full px-3 text-[12px] font-medium disabled:opacity-40"
            >
              保存
            </button>
            {key.configured && (
              <button
                type="button"
                onClick={() => saveKey(key.id, "")}
                disabled={savingKey !== null}
                className="h-7 shrink-0 whitespace-nowrap rounded-full px-2 text-[12px] text-rose-400 transition hover:bg-rose-500/12 disabled:opacity-40"
              >
                清除
              </button>
            )}
          </FormRow>
        ))}
      </FormSection>

      <FormSection title="AI 接管">
        <button type="button" onClick={() => setAiOpen(true)} className="ui-row flex h-12 w-full items-center gap-3 px-3.5 text-left transition hover:bg-hover">
          <span className="min-w-0 flex-1 truncate text-[13px] text-zinc-100">接入 Claude Code、Codex 等 AI 助手</span>
          <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500" />
        </button>
      </FormSection>
      <AiBridgeModal open={aiOpen} onClose={() => setAiOpen(false)} onToast={onToast} />

      <FormSection title="自动导入" footer="AI 助手写入此目录的交接文件会被自动认领并导入为节点。">
        <FormRow title="收件箱目录" icon={<IconTile tone="bg-sky-500"><FolderSync className="h-[15px] w-[15px]" /></IconTile>}>
          <span className="max-w-[340px] select-text truncate font-code text-[12px] text-zinc-400" title={settings.inboxDir}>
            {settings.inboxDir}
          </span>
        </FormRow>
      </FormSection>
    </div>
  );
};
