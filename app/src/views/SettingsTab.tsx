import React, { useState } from "react";
import {
  AlertTriangle,
  ArrowDownCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderSync,
  KeyRound,
  Loader2,
  Maximize2,
  Radar,
  RefreshCw,
  Sliders,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isTauriRuntime } from "../lib/tauri";
import {
  FALLBACK_RELEASES_URL,
  formatTagVersion,
  summarizeReleaseNotes,
} from "../lib/updater";
import { UpdateMeterBar } from "../components/UpdatePrimitives";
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
}) => {
  const [abuseKeyInput, setAbuseKeyInput] = useState("");
  const [ipqsKeyInput, setIpqsKeyInput] = useState("");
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

  const openReleasePage = () => {
    if (isTauriRuntime()) {
      void openUrl(releasePageUrl);
      return;
    }
    window.open(releasePageUrl, "_blank", "noopener,noreferrer");
  };

  const handleSaveAbuseKey = async () => {
    const trimmed = abuseKeyInput.trim();
    if (!trimmed) return;
    setSavingKey("abuseipdb");
    try {
      if (await onSaveIntelKeys({ abuseipdbKey: trimmed })) setAbuseKeyInput("");
    } finally {
      setSavingKey(null);
    }
  };

  const handleClearAbuseKey = async () => {
    setSavingKey("abuseipdb");
    try {
      if (await onSaveIntelKeys({ abuseipdbKey: "" })) setAbuseKeyInput("");
    } finally {
      setSavingKey(null);
    }
  };

  const handleSaveIpqsKey = async () => {
    const trimmed = ipqsKeyInput.trim();
    if (!trimmed) return;
    setSavingKey("ipqs");
    try {
      if (await onSaveIntelKeys({ ipqsKey: trimmed })) setIpqsKeyInput("");
    } finally {
      setSavingKey(null);
    }
  };

  const handleClearIpqsKey = async () => {
    setSavingKey("ipqs");
    try {
      if (await onSaveIntelKeys({ ipqsKey: "" })) setIpqsKeyInput("");
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Software Update Panel */}
      <div
        className={`glass-card rounded-2xl p-5 ${
          isUpdateActive ? "ring-1 ring-emerald-500/25" : ""
        }`}
      >
        <div className="flex flex-wrap items-center gap-3.5">
          <span
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
              isUpdateActive
                ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-400"
                : updateStage === "up-to-date"
                  ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-400"
                  : "border-white/10 bg-black/30 text-zinc-300"
            }`}
          >
            {isUpdateBusy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : isUpdateActive ? (
              <ArrowDownCircle className="h-4.5 w-4.5" />
            ) : updateStage === "up-to-date" ? (
              <CheckCircle2 className="h-4 w-4" />
            ) : (
              <RefreshCw className={`h-4 w-4 ${updateStage === "checking" ? "animate-spin" : ""}`} />
            )}
          </span>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[14px] font-semibold text-zinc-100">
                {isUpdateActive && latestTag ? `发现新版本 ${latestTag}` : "软件更新"}
              </span>
              <span className="font-mono-num shrink-0 whitespace-nowrap text-[11.5px] text-zinc-400">
                {isUpdateActive && latestTag ? `${currentTag} → ${latestTag}` : currentTag}
              </span>
              {updateStage === "checking" && (
                <span className="shrink-0 whitespace-nowrap rounded-full border border-white/10 bg-white/6 px-2 py-0.5 text-[10.5px] font-medium text-zinc-300">
                  检查中
                </span>
              )}
              {updateStage === "up-to-date" && (
                <span className="shrink-0 whitespace-nowrap rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-medium text-emerald-300">
                  已是最新
                </span>
              )}
              <button
                type="button"
                onClick={openReleasePage}
                title="在浏览器中查看 GitHub 更新日志与历史安装包"
                className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 whitespace-nowrap text-[11px] text-zinc-400 underline-offset-4 transition hover:text-zinc-200 hover:underline"
              >
                <span>更新日志</span>
                <ExternalLink className="h-2.5 w-2.5 opacity-75" />
              </button>
            </div>

            <p
              className="mt-1 truncate text-[12px] text-zinc-400"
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
                    : "支持应用内 Ed25519 验签与自动重启更新"}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {isUpdateBusy ? (
              <button
                type="button"
                onClick={onOpenUpdateOverlay}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/10 bg-white/8 px-3.5 py-2 text-[12px] font-medium text-zinc-100 transition hover:bg-white/12"
              >
                <Maximize2 className="h-3.5 w-3.5" />
                <span>查看更新进度</span>
              </button>
            ) : updateStage === "available" ? (
              <button
                type="button"
                onClick={onInstallUpdate}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500 px-4 py-2 text-[12px] font-medium text-zinc-950 transition hover:bg-emerald-400"
              >
                <Download className="h-3.5 w-3.5" />
                <span>立即自动更新</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onCheckUpdate}
                disabled={updateStage === "checking"}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl bg-white/10 px-4 py-2 text-[12px] font-medium text-zinc-100 transition hover:bg-white/15 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${updateStage === "checking" ? "animate-spin" : ""}`} />
                <span>
                  {updateStage === "checking"
                    ? "检查中..."
                    : updateStage === "error"
                      ? "重试检查"
                      : "检查更新"}
                </span>
              </button>
            )}
          </div>
        </div>

        {isUpdateBusy && (
          <button
            type="button"
            onClick={onOpenUpdateOverlay}
            aria-label="展开全屏更新视图"
            title="点击展开全屏更新视图"
            className="mt-3.5 block w-full cursor-pointer text-left"
          >
            <UpdateMeterBar
              value={updateStage === "downloading" ? progressPct / 100 : 1}
              height={6}
              shimmer
              indeterminate={updateStage === "downloading" && totalBytes <= 0}
              tone={updateStage === "installing" ? "verify" : "progress"}
            />
          </button>
        )}

        {updateStage === "error" && updateError && (
          <div className="mt-3.5 flex items-center justify-between gap-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-[12px]">
            <span className="flex min-w-0 items-center gap-2 text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{updateError}</span>
            </span>
            <button
              type="button"
              onClick={openReleasePage}
              className="shrink-0 cursor-pointer whitespace-nowrap font-medium text-zinc-200 underline underline-offset-4 hover:opacity-80"
            >
              手动下载
            </button>
          </div>
        )}

        <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-white/7 bg-black/30 px-4 py-3">
          <div className="min-w-0">
            <div className="text-[12.5px] font-medium text-zinc-100">后台自动检查更新</div>
            <div className="mt-0.5 text-[11px] text-zinc-400">
              启动时及每 6 小时静默检测新版本
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.autoCheckUpdates}
            onClick={() => onSaveSettings({ autoCheckUpdates: !settings.autoCheckUpdates })}
            className={`relative h-6 w-11 shrink-0 cursor-pointer rounded-full transition ${
              settings.autoCheckUpdates ? "bg-emerald-500" : "bg-white/15"
            }`}
          >
            <span
              className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${
                settings.autoCheckUpdates ? "left-[22px]" : "left-0.5"
              }`}
            />
          </button>
        </div>
      </div>

      {/* Menu Bar / System Tray & Polling */}
      <div className="glass-card rounded-2xl p-5">
        <div className="mb-4 flex items-center gap-2 text-[14px] font-semibold text-zinc-100">
          <Sliders className="h-4 w-4 text-sky-400" />
          {platformInfo.supportsTrayTitle ? "外观与状态栏" : "外观与系统托盘"}
        </div>

        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/7 bg-black/30 px-4 py-3">
          <div className="text-[12.5px] font-medium text-zinc-100">外观主题</div>
          <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-black/35 p-1">
            {[
              { id: "titanium", label: "简洁白 · 浅色" },
              { id: "obsidian", label: "曜石黑 · 暗夜" },
            ].map((opt) => (
              <button
                key={opt.id}
                onClick={() => onSaveSettings({ theme: opt.id })}
                className={`shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 text-[11.5px] font-medium transition ${
                  (settings.theme || "titanium") === opt.id
                    ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500/40"
                    : "text-zinc-400 hover:bg-white/10"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {platformInfo.supportsTrayTitle ? (
          <div className="grid grid-cols-2 gap-3.5">
            <div className="rounded-xl border border-white/7 bg-black/30 p-4">
              <div className="text-[12.5px] font-medium text-zinc-100">状态栏显示</div>
              <div className="mt-3 grid grid-cols-3 gap-1.5">
                {[
                  { id: "speed-rtt", label: "网速+延迟" },
                  { id: "rtt-only", label: "仅延迟" },
                  { id: "dot-only", label: "极简图标" },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => onSaveSettings({ trayDisplay: opt.id })}
                    className={`shrink-0 whitespace-nowrap rounded-lg py-1.5 text-[11.5px] font-medium transition ${
                      settings.trayDisplay === opt.id
                        ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500/40"
                        : "bg-white/5 text-zinc-400 hover:bg-white/10"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-white/7 bg-black/30 p-4">
              <div className="text-[12.5px] font-medium text-zinc-100">刷新频率</div>
              <div className="mt-3 flex items-center gap-3 font-mono-num text-[12px]">
                <label className="flex items-center gap-1.5 text-zinc-300">
                  <span>活跃</span>
                  <select
                    value={settings.pollActiveSecs}
                    onChange={(e) => onSaveSettings({ pollActiveSecs: Number(e.target.value) })}
                    className="rounded-lg border border-white/10 bg-[#0d1018] px-2 py-1 text-zinc-100"
                  >
                    <option value={1}>1s</option>
                    <option value={2}>2s</option>
                    <option value={3}>3s</option>
                    <option value={5}>5s</option>
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-zinc-300">
                  <span>后台</span>
                  <select
                    value={settings.pollIdleSecs}
                    onChange={(e) => onSaveSettings({ pollIdleSecs: Number(e.target.value) })}
                    className="rounded-lg border border-white/10 bg-[#0d1018] px-2 py-1 text-zinc-100"
                  >
                    <option value={10}>10s</option>
                    <option value={15}>15s</option>
                    <option value={30}>30s</option>
                    <option value={60}>60s</option>
                  </select>
                </label>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/7 bg-black/30 px-4 py-3">
            <div className="text-[12.5px] font-medium text-zinc-100">刷新频率</div>
            <div className="flex items-center gap-3 font-mono-num text-[12px]">
              <label className="flex items-center gap-1.5 text-zinc-300">
                <span>活跃</span>
                <select
                  value={settings.pollActiveSecs}
                  onChange={(e) => onSaveSettings({ pollActiveSecs: Number(e.target.value) })}
                  className="rounded-lg border border-white/10 bg-[#0d1018] px-2 py-1 text-zinc-100"
                >
                  <option value={1}>1s</option>
                  <option value={2}>2s</option>
                  <option value={3}>3s</option>
                  <option value={5}>5s</option>
                </select>
              </label>
              <label className="flex items-center gap-1.5 text-zinc-300">
                <span>后台</span>
                <select
                  value={settings.pollIdleSecs}
                  onChange={(e) => onSaveSettings({ pollIdleSecs: Number(e.target.value) })}
                  className="rounded-lg border border-white/10 bg-[#0d1018] px-2 py-1 text-zinc-100"
                >
                  <option value={10}>10s</option>
                  <option value={15}>15s</option>
                  <option value={30}>30s</option>
                  <option value={60}>60s</option>
                </select>
              </label>
            </div>
          </div>
        )}

        <div className="mt-3.5 grid grid-cols-2 gap-3.5">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-white/7 bg-black/30 px-4 py-3">
            <div className="text-[12.5px] font-medium text-zinc-100">开机自启</div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.launchAtLogin}
              onClick={() => onSaveSettings({ launchAtLogin: !settings.launchAtLogin })}
              className={`relative h-6 w-11 shrink-0 rounded-full transition ${
                settings.launchAtLogin ? "bg-emerald-500" : "bg-white/15"
              }`}
            >
              <span
                className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${
                  settings.launchAtLogin ? "left-[22px]" : "left-0.5"
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-xl border border-white/7 bg-black/30 px-4 py-3">
            <div className="text-[12.5px] font-medium text-zinc-100">演示模式</div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.demoMode}
              onClick={() => onSaveSettings({ demoMode: !settings.demoMode })}
              className={`relative h-6 w-11 shrink-0 rounded-full transition ${
                settings.demoMode ? "bg-emerald-500" : "bg-white/15"
              }`}
            >
              <span
                className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${
                  settings.demoMode ? "left-[22px]" : "left-0.5"
                }`}
              />
            </button>
          </div>
        </div>
      </div>

      {/* IP Care & Optional Threat Intel Keys */}
      <div className="glass-card rounded-2xl p-5">
        <div className="mb-3.5 flex items-center gap-2 text-[14px] font-semibold text-zinc-100">
          <Radar className="h-4 w-4 text-emerald-400" />
          IP 养护与可选情报源
        </div>

        <div className="flex items-center justify-between gap-3 rounded-xl border border-white/7 bg-black/30 px-4 py-3">
          <div className="text-[12.5px] font-medium text-zinc-100">每日后台静默巡检 IP</div>
          <button
            type="button"
            role="switch"
            aria-checked={dailyIpCareEnabled}
            onClick={() => onSaveSettings({ ipCareDailyCheck: !dailyIpCareEnabled })}
            className={`relative h-6 w-11 shrink-0 rounded-full transition ${
              dailyIpCareEnabled ? "bg-emerald-500" : "bg-white/15"
            }`}
          >
            <span
              className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${
                dailyIpCareEnabled ? "left-[22px]" : "left-0.5"
              }`}
            />
          </button>
        </div>

        <div className="mt-3.5 grid grid-cols-2 gap-3.5">
          {/* AbuseIPDB Key */}
          <div className="rounded-xl border border-white/7 bg-black/30 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-100">
                <KeyRound className="h-3.5 w-3.5 text-sky-400" />
                AbuseIPDB API Key
              </span>
              <span
                className={`shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                  intelKeysStatus.abuseipdbConfigured
                    ? "border-emerald-500/30 bg-emerald-500/12 text-emerald-300"
                    : "border-white/10 bg-white/5 text-zinc-400"
                }`}
              >
                {intelKeysStatus.abuseipdbConfigured ? "已配置" : "未配置"}
              </span>
            </div>
            <div className="mt-2.5 flex items-center gap-2">
              <input
                type="password"
                aria-label="AbuseIPDB API Key"
                disabled={savingKey !== null}
                value={abuseKeyInput}
                onChange={(e) => setAbuseKeyInput(e.target.value)}
                placeholder={intelKeysStatus.abuseipdbConfigured ? "输入新 Key 以覆盖" : "免费注册后填入（可选）"}
                className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono-num text-[11.5px] text-zinc-100 outline-none focus:border-emerald-500/50"
              />
              <button
                type="button"
                onClick={handleSaveAbuseKey}
                disabled={savingKey !== null || !abuseKeyInput.trim()}
                className="shrink-0 whitespace-nowrap rounded-lg bg-emerald-500 px-3 py-1.5 text-[11.5px] font-medium text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-45"
              >
                保存
              </button>
              {intelKeysStatus.abuseipdbConfigured && (
                <button
                  type="button"
                  onClick={handleClearAbuseKey}
                  disabled={savingKey !== null}
                  className="shrink-0 whitespace-nowrap rounded-lg border border-white/10 bg-white/6 px-2.5 py-1.5 text-[11.5px] text-zinc-300 transition hover:bg-white/12 disabled:opacity-45"
                >
                  清除
                </button>
              )}
            </div>
          </div>

          {/* IPQS Key */}
          <div className="rounded-xl border border-white/7 bg-black/30 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-100">
                <KeyRound className="h-3.5 w-3.5 text-sky-400" />
                IPQS API Key
              </span>
              <span
                className={`shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                  intelKeysStatus.ipqsConfigured
                    ? "border-emerald-500/30 bg-emerald-500/12 text-emerald-300"
                    : "border-white/10 bg-white/5 text-zinc-400"
                }`}
              >
                {intelKeysStatus.ipqsConfigured ? "已配置" : "未配置"}
              </span>
            </div>
            <div className="mt-2.5 flex items-center gap-2">
              <input
                type="password"
                aria-label="IPQS API Key"
                disabled={savingKey !== null}
                value={ipqsKeyInput}
                onChange={(e) => setIpqsKeyInput(e.target.value)}
                placeholder={intelKeysStatus.ipqsConfigured ? "输入新 Key 以覆盖" : "免费注册后填入（可选）"}
                className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono-num text-[11.5px] text-zinc-100 outline-none focus:border-emerald-500/50"
              />
              <button
                type="button"
                onClick={handleSaveIpqsKey}
                disabled={savingKey !== null || !ipqsKeyInput.trim()}
                className="shrink-0 whitespace-nowrap rounded-lg bg-emerald-500 px-3 py-1.5 text-[11.5px] font-medium text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-45"
              >
                保存
              </button>
              {intelKeysStatus.ipqsConfigured && (
                <button
                  type="button"
                  onClick={handleClearIpqsKey}
                  disabled={savingKey !== null}
                  className="shrink-0 whitespace-nowrap rounded-lg border border-white/10 bg-white/6 px-2.5 py-1.5 text-[11.5px] text-zinc-300 transition hover:bg-white/12 disabled:opacity-45"
                >
                  清除
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="mt-3 text-[11px] text-zinc-400">
          仅存于本地 <code className="font-mono-num text-zinc-300">~/.config/clearpath/intel_keys.json</code>（仅当前用户可访问），不填也可使用。
        </div>
      </div>

      {/* Zero-Touch AI Inbox */}
      <div className="glass-card rounded-2xl p-5">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
          <FolderSync className="h-4 w-4 text-emerald-400" />
          自动导入目录
        </div>
        <div className="mt-2.5 select-text rounded-xl border border-white/8 bg-black/40 px-3.5 py-2.5 font-mono-num text-[11.5px] text-zinc-300">
          {settings.inboxDir}
        </div>
      </div>
    </div>
  );
};
