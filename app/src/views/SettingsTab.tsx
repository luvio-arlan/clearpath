import brandIcon from "../../src-tauri/icons/128x128.png";
import { TRAY_OPTIONS } from "../lib/tray";
import type React from "react";
import { Suspense, lazy, useState } from "react";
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
  ShieldCheck,
  SlidersHorizontal,
  Volume2,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isTauriRuntime } from "../lib/tauri";
import { playCue, setSoundsEnabled, soundsEnabled } from "../lib/sound";
import { FALLBACK_RELEASES_URL, formatTagVersion, summarizeReleaseNotes } from "../lib/updater";
import { UpdateMeterBar } from "../components/UpdatePrimitives";
import { GlassTransparencyControl } from "../components/GlassTransparencyControl";
import { EngineServiceSection } from "../components/engine/EngineServiceSection";
import { FormRow, FormSection, IconTile, SegmentedControl, Switch } from "../components/ui/Controls";
import { BackupSection } from "../components/settings/BackupSection";
import { ShortcutSection } from "../components/settings/ShortcutSection";
import type { NavKey } from "../lib/workspace";
import type { AppSettings, AppSettingsPatch, GitHubReleaseInfo, IpIntelKeysPatch, IpIntelKeysStatus, PlatformInfo } from "../types/telemetry";
import type { UpdateStage } from "../hooks/useUpdater";
import pkg from "../../package.json";

const AiBridgeModal = lazy(() => import("../components/AiBridgePanel").then((m) => ({ default: m.AiBridgeModal })));

interface SettingsTabProps {
  pro: boolean;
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
  onNavigate?: (page: NavKey) => void;
  onToast: (msg: string) => void;
}

export const SettingsTab: React.FC<SettingsTabProps> = ({
  platformInfo,
  pro,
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
  onNavigate,
  onToast,
}) => {
  const [abuseKeyInput, setAbuseKeyInput] = useState("");
  const [ipqsKeyInput, setIpqsKeyInput] = useState("");
  const [releaseLinkFailed, setReleaseLinkFailed] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiLoaded, setAiLoaded] = useState(false);
  const openAiBridge = () => {
    setAiLoaded(true);
    setAiOpen(true);
  };
  const [sounds, setSounds] = useState(soundsEnabled);
  const [savingKey, setSavingKey] = useState<"abuseipdb" | "ipqs" | null>(null);

  if (!settings) {
    return (
      <div
        role="status"
        className="mx-auto flex max-w-[680px] items-center justify-center rounded-2xl border border-hairline bg-well px-6 py-10 text-[13px] text-zinc-400"
      >
        正在读取偏好设置…
      </div>
    );
  }

  const dailyIpCareEnabled = settings.ipCareDailyCheck ?? true;
  const currentTag = formatTagVersion(releaseInfo?.currentVersion ?? pkg.version) ?? `v${pkg.version}`;
  const latestTag = releaseInfo?.hasUpdate ? formatTagVersion(releaseInfo.latestVersion) : null;
  const isUpdateActive = updateStage === "available" || updateStage === "downloading" || updateStage === "installing";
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
    <div className="mx-auto flex max-w-[760px] flex-col gap-5 pb-4 pt-1">
      <FormSection title="外观">
        <FormRow
          title="外观主题"
          icon={
            <IconTile tone="bg-indigo-500">
              <Palette className="h-[15px] w-[15px]" />
            </IconTile>
          }
        >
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
          icon={
            <IconTile tone="bg-sky-500">
              <Volume2 className="h-[15px] w-[15px]" />
            </IconTile>
          }
        >
          <span data-sound="off">
            <Switch
              label="界面音效"
              checked={sounds}
              onChange={(on) => {
                setSoundsEnabled(on);
                setSounds(on);
                if (on) playCue("success", { fromGesture: true });
              }}
            />
          </span>
        </FormRow>
        <GlassTransparencyControl value={settings.glassTransparency} onCommit={(glassTransparency) => onSaveSettings({ glassTransparency })} />
        {platformInfo.supportsTrayTitle && (
          <FormRow
            title="状态栏显示"
            icon={
              <IconTile tone="bg-zinc-500">
                <PanelTop className="h-[15px] w-[15px]" />
              </IconTile>
            }
          >
            <SegmentedControl
              label="状态栏显示"
              size="sm"
              value={settings.trayDisplay}
              options={TRAY_OPTIONS}
              onChange={(trayDisplay) => onSaveSettings({ trayDisplay })}
            />
          </FormRow>
        )}
      </FormSection>

      <FormSection title="通用">
        <FormRow
          title="登录时启动"
          icon={
            <IconTile tone="bg-emerald-500">
              <Power className="h-[15px] w-[15px]" />
            </IconTile>
          }
        >
          <Switch label="登录时启动" checked={settings.launchAtLogin} onChange={(launchAtLogin) => onSaveSettings({ launchAtLogin })} />
        </FormRow>
        {pro && (
          <FormRow
            title="演示模式"
            subtitle="使用内置示例数据预览全部界面"
            icon={
              <IconTile tone="bg-amber-500">
                <Play className="h-[14px] w-[14px]" />
              </IconTile>
            }
          >
            <Switch label="演示模式" checked={settings.demoMode} onChange={(demoMode) => onSaveSettings({ demoMode })} />
          </FormRow>
        )}
      </FormSection>

      <FormSection title="AI Agent 接入" footer="用自然语言控制线路、排查 DNS / IPv6 泄露与管理 Fake-IP 白名单。">
        <button
          type="button"
          onClick={openAiBridge}
          className="ui-row ui-row-iconed flex min-h-[54px] w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-hover"
        >
          <IconTile tone="bg-emerald-500">
            <span className="text-[11px] font-bold leading-none tracking-[-0.04em]">AI</span>
          </IconTile>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium text-zinc-100">接入 AI Agent</span>
            <span className="mt-0.5 block truncate text-[12px] text-zinc-500">支持 Antigravity、OpenCode、Claude、Codex、Cursor 及任意 MCP 客户端</span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500" />
        </button>
      </FormSection>

      {onNavigate && (
        <FormSection title="防泄露与白名单">
          <button
            type="button"
            onClick={() => onNavigate("config")}
            className="ui-row ui-row-iconed flex min-h-[52px] w-full items-center gap-3 px-4 py-2.5 text-left transition hover:bg-hover"
          >
            <IconTile tone="bg-teal-500">
              <SlidersHorizontal className="h-[14px] w-[14px]" />
            </IconTile>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium text-zinc-100">DNS / IPv6 防泄露与 Fake-IP 白名单</span>
              <span className="mt-0.5 block truncate text-[12px] text-zinc-500">直接开关防泄露保护，添加公司 IP 段与内网域名白名单</span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500" />
          </button>
          <button
            type="button"
            onClick={() => onNavigate("shield")}
            className="ui-row ui-row-iconed flex min-h-[52px] w-full items-center gap-3 px-4 py-2.5 text-left transition hover:bg-hover"
          >
            <IconTile tone="bg-sky-500">
              <ShieldCheck className="h-[15px] w-[15px]" />
            </IconTile>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium text-zinc-100">运行 DNS 与 IPv6 泄露检测</span>
              <span className="mt-0.5 block truncate text-[12px] text-zinc-500">实测当前出口 IPv4、递归 DNS 解析器归属与 IPv6 泄露风险</span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500" />
          </button>
        </FormSection>
      )}

      <EngineServiceSection pro={pro} os={platformInfo.os} settings={settings} onSaveSettings={onSaveSettings} />

      <FormSection title="软件更新">
        <div className="ui-row px-3.5 py-3.5">
          <div className="flex items-center gap-3.5">
            <img src={brandIcon} alt="" className="h-11 w-11 shrink-0 rounded-[11px] shadow-sm" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[14px] font-semibold text-zinc-100">Clearpath</span>
                <span className="font-mono-num text-[12px] text-zinc-400">{isUpdateActive && latestTag ? `${currentTag} → ${latestTag}` : currentTag}</span>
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
                    ? stageDetail || "正在验证更新，完成后自动重启…"
                    : isUpdateActive
                      ? releaseNotesSummary
                      : "安装更新后将自动重启"}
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
              {releaseLinkFailed && (
                <p role="status" className="text-[12px] text-rose-400">
                  无法打开更新页面
                </p>
              )}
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
            <div className="mt-3 pl-[58px]">
              <UpdateMeterBar
                value={updateStage === "downloading" ? progressPct / 100 : 1}
                height={4}
                shimmer
                indeterminate={updateStage === "downloading" && totalBytes <= 0}
                tone={updateStage === "installing" ? "verify" : "progress"}
              />
            </div>
          )}

          {updateStage === "error" && updateError && (
            <div className="ml-[58px] mt-3 flex items-center justify-between gap-3 rounded-[10px] bg-amber-500/12 px-3 py-2 text-[12px]">
              <span className="flex min-w-0 items-center gap-2 text-amber-400">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{updateError}</span>
              </span>
              <button type="button" onClick={openReleasePage} className="shrink-0 cursor-pointer whitespace-nowrap font-medium text-sky-400 hover:opacity-80">
                手动下载
              </button>
            </div>
          )}
        </div>
        <FormRow title="自动检查更新" subtitle="启动时检查，之后每 6 小时一次">
          <Switch label="自动检查更新" checked={settings.autoCheckUpdates} onChange={(autoCheckUpdates) => onSaveSettings({ autoCheckUpdates })} />
        </FormRow>
      </FormSection>

      {pro && (
        <>
          <ShortcutSection
            enabled={Boolean(settings.globalShortcuts)}
            mac={platformInfo.os === "macos"}
            onChange={(globalShortcuts) => void onSaveSettings({ globalShortcuts })}
          />

          <BackupSection onToast={onToast} />

          <FormSection title="IP 养护与情报源" footer="密钥仅保存在本机，未填写时跳过对应服务。">
            <FormRow
              title="每日后台巡检 IP"
              icon={
                <IconTile tone="bg-emerald-500">
                  <Radar className="h-[15px] w-[15px]" />
                </IconTile>
              }
            >
              <Switch label="每日后台巡检 IP" checked={dailyIpCareEnabled} onChange={(ipCareDailyCheck) => onSaveSettings({ ipCareDailyCheck })} />
            </FormRow>
            {intelKeys.map((key) => (
              <FormRow
                key={key.id}
                title={`${key.name} API Key`}
                subtitle={key.configured ? "已配置" : "可选 · 未配置"}
                icon={
                  <IconTile tone="bg-zinc-500">
                    <KeyRound className="h-[14px] w-[14px]" />
                  </IconTile>
                }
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

          <FormSection title="自动导入" footer="自动导入此目录中的节点交接文件。">
            <FormRow
              title="收件箱目录"
              icon={
                <IconTile tone="bg-sky-500">
                  <FolderSync className="h-[15px] w-[15px]" />
                </IconTile>
              }
            >
              <span className="max-w-[340px] select-text truncate font-code text-[12px] text-zinc-400" title={settings.inboxDir}>
                {settings.inboxDir}
              </span>
            </FormRow>
          </FormSection>
        </>
      )}
      {aiLoaded && (
        <Suspense fallback={null}>
          <AiBridgeModal open={aiOpen} onClose={() => setAiOpen(false)} onToast={onToast} />
        </Suspense>
      )}
    </div>
  );
};
