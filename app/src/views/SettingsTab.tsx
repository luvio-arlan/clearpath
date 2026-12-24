import { TRAY_OPTIONS } from "../lib/tray";
import type React from "react";
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, FolderSync, KeyRound, Loader2, Palette, PanelTop, Play, Power, Radar, ShieldCheck, SlidersHorizontal, Volume2 } from "lucide-react";
import { playCue, setSoundsEnabled, soundsEnabled } from "../lib/sound";
import { SoftwareUpdateSection } from "../components/settings/SoftwareUpdateSection";
import { GlassTransparencyControl } from "../components/GlassTransparencyControl";
import { EngineServiceSection } from "../components/engine/EngineServiceSection";
import { FormRow, FormSection, IconTile, SegmentedControl, Switch } from "../components/ui/Controls";
import { BackupSection } from "../components/settings/BackupSection";
import { ShortcutSection } from "../components/settings/ShortcutSection";
import { Select } from "../components/ui/Select";
import { useTransientFlag } from "../hooks/useTransientFlag";
import { prefersReducedMotion } from "../lib/motion";
import type { NavKey } from "../lib/workspace";
import type { AppSettings, AppSettingsPatch, GitHubReleaseInfo, IpIntelKeysPatch, IpIntelKeysStatus, PlatformInfo } from "../types/telemetry";
import type { UpdateStage } from "../hooks/useUpdater";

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
  downloadedBytes: number;
  bytesPerSec: number;
  stageDetail: string | null;
  updateError: string | null;
  onCheckUpdate: () => void;
  onInstallUpdate: () => void;
  onOpenUpdateOverlay: () => void;
  onNavigate?: (page: NavKey) => void;
  onToast: (msg: string) => void;
}

type SectionId = "appearance" | "network" | "agents" | "updates";

const SECTIONS: ReadonlyArray<{ id: SectionId; label: string }> = [
  { id: "appearance", label: "外观与通用" },
  { id: "network", label: "网络与保护" },
  { id: "agents", label: "接入与快捷键" },
  { id: "updates", label: "更新与备份" },
];

const KEY_NAME = { abuseipdb: "AbuseIPDB", ipqs: "IPQS" } as const;

interface GroupProps {
  id: SectionId;
  title: string;
  register: (id: SectionId, el: HTMLElement | null) => void;
  children: React.ReactNode;
}

const SettingsGroup: React.FC<GroupProps> = ({ id, title, register, children }) => (
  <section id={`settings-${id}`} ref={(el) => register(id, el)} aria-labelledby={`settings-heading-${id}`} className="flex scroll-mt-2 flex-col gap-5">
    <h2 id={`settings-heading-${id}`} tabIndex={-1} className="px-1 text-[15px] font-semibold tracking-[-0.01em] text-[var(--ink-primary)] outline-none">
      {title}
    </h2>
    {children}
  </section>
);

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
  downloadedBytes,
  bytesPerSec,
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
  const [aiOpen, setAiOpen] = useState(false);
  const [aiLoaded, setAiLoaded] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [sounds, setSounds] = useState(soundsEnabled);
  const [savingKey, setSavingKey] = useState<"abuseipdb" | "ipqs" | null>(null);
  const [savedKey, setSavedKey] = useState<"abuseipdb" | "ipqs" | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<"abuseipdb" | "ipqs" | null>(null);
  const [savedFlash, flashSaved] = useTransientFlag(1800);

  const [active, setActive] = useState<SectionId>("appearance");
  const rootRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<Partial<Record<SectionId, HTMLElement | null>>>({});
  const register = useCallback((id: SectionId, el: HTMLElement | null) => {
    sectionRefs.current[id] = el;
  }, []);

  // 点选分组引发的滚动期间锁定高亮：否则会逐个闪过途经分组，靠近页尾的分组也会被滚动位置改掉。
  const jumpTimer = useRef(0);
  const holdJump = useCallback(() => {
    window.clearTimeout(jumpTimer.current);
    jumpTimer.current = window.setTimeout(() => {
      jumpTimer.current = 0;
    }, 160);
  }, []);
  const goTo = useCallback(
    (id: SectionId) => {
      setActive(id);
      holdJump();
      const el = sectionRefs.current[id];
      if (!el) return;
      el.scrollIntoView({ block: "start", behavior: prefersReducedMotion() ? "auto" : "smooth" });
      el.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    },
    [holdJump],
  );

  // 分组定位跟随滚动位置；设置读取完成、内容挂载后才开始监听。
  const loaded = Boolean(settings);
  // biome-ignore lint/correctness/useExhaustiveDependencies: loaded 变化时内容才挂载，需要重新绑定
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const scroller = root.closest<HTMLElement>(".cockpit-scroll") ?? null;
    let raf = 0;
    const update = () => {
      raf = 0;
      const top = (scroller ? scroller.getBoundingClientRect().top : 0) + 96;
      let next: SectionId = "appearance";
      for (const { id } of SECTIONS) {
        const el = sectionRefs.current[id];
        if (el && el.getBoundingClientRect().top <= top) next = id;
      }
      if (scroller && scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) next = "updates";
      setActive((prev) => (prev === next ? prev : next));
    };
    const schedule = () => {
      if (jumpTimer.current) holdJump();
      else if (!raf) raf = window.requestAnimationFrame(update);
    };
    update();
    const target: HTMLElement | Window = scroller ?? window;
    target.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      target.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.clearTimeout(jumpTimer.current);
      jumpTimer.current = 0;
    };
  }, [loaded, holdJump]);

  const handleAiLoaded = useCallback(() => setAiLoading(false), []);
  const openAiBridge = () => {
    if (aiLoading) return;
    setAiLoaded(true);
    setAiLoading(true);
    setAiOpen(true);
  };

  if (!settings) {
    return (
      <div
        role="status"
        className="mx-auto flex max-w-[680px] items-center justify-center rounded-2xl border border-hairline bg-well px-6 py-10 text-[13px] text-[var(--ink-muted)]"
      >
        正在读取偏好设置…
      </div>
    );
  }

  const dailyIpCareEnabled = settings.ipCareDailyCheck ?? true;
  const saveKey = async (which: "abuseipdb" | "ipqs", raw: string) => {
    const value = raw.trim();
    setSavingKey(which);
    try {
      const ok = await onSaveIntelKeys(which === "abuseipdb" ? { abuseipdbKey: value } : { ipqsKey: value });
      if (ok) {
        (which === "abuseipdb" ? setAbuseKeyInput : setIpqsKeyInput)("");
        setSavedKey(which);
        flashSaved();
      }
    } finally {
      setSavingKey(null);
    }
  };

  const intelKeys = [
    { id: "abuseipdb" as const, configured: intelKeysStatus.abuseipdbConfigured, input: abuseKeyInput, setInput: setAbuseKeyInput },
    { id: "ipqs" as const, configured: intelKeysStatus.ipqsConfigured, input: ipqsKeyInput, setInput: setIpqsKeyInput },
  ];

  return (
    <div className="mx-auto w-full max-w-[860px] pb-4 pt-1">
      <div ref={rootRef} className="@container">
        <div className="mb-4 @min-[720px]:hidden">
          <Select<SectionId>
            aria-label="设置分组"
            prefix="分组"
            size="md"
            className="w-full"
            menuMinWidth={220}
            value={active}
            options={SECTIONS.map((s) => ({ value: s.id, label: s.label }))}
            onChange={goTo}
          />
        </div>
        <div className="grid gap-6 @min-[720px]:grid-cols-[148px_minmax(0,1fr)]">
          <nav aria-label="设置分组" className="sticky top-0 hidden self-start @min-[720px]:flex @min-[720px]:flex-col @min-[720px]:gap-0.5">
            {SECTIONS.map((s) => {
              const current = active === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  aria-current={current ? "true" : undefined}
                  onClick={() => goTo(s.id)}
                  className={`flex h-[34px] items-center rounded-[var(--radius-control)] px-3 text-left text-[13px] transition-colors ${
                    current
                      ? "bg-[var(--nav-sel)] font-medium text-[var(--ink-primary)]"
                      : "text-[var(--ink-secondary)] hover:bg-hover hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <span className="truncate">{s.label}</span>
                </button>
              );
            })}
            <p className="mt-3 px-3 text-[12px] leading-[17px] text-[var(--ink-muted)]">开关与选项切换即时生效；文本类设置保存后生效。</p>
          </nav>

          <div className="flex min-w-0 flex-col gap-8">
            <SettingsGroup id="appearance" title="外观与通用" register={register}>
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
            </SettingsGroup>

            <SettingsGroup id="network" title="网络与保护" register={register}>
              {onNavigate && (
                <FormSection title="防泄露与白名单">
                  <button
                    type="button"
                    onClick={() => onNavigate("config")}
                    className="ui-row ui-row-iconed flex min-h-[52px] w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-hover"
                  >
                    <IconTile tone="bg-teal-500">
                      <SlidersHorizontal className="h-[14px] w-[14px]" />
                    </IconTile>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-[var(--ink-primary)]">DNS / IPv6 防泄露与 Fake-IP 白名单</span>
                      <span className="mt-0.5 block truncate text-[12px] text-[var(--ink-muted)]">直接开关防泄露保护，添加公司 IP 段与内网域名白名单</span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate("shield")}
                    className="ui-row ui-row-iconed flex min-h-[52px] w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-hover"
                  >
                    <IconTile tone="bg-sky-500">
                      <ShieldCheck className="h-[15px] w-[15px]" />
                    </IconTile>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-[var(--ink-primary)]">运行 DNS 与 IPv6 泄露检测</span>
                      <span className="mt-0.5 block truncate text-[12px] text-[var(--ink-muted)]">实测当前出口 IPv4、递归 DNS 解析器归属与 IPv6 泄露风险</span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" />
                  </button>
                </FormSection>
              )}

              <EngineServiceSection pro={pro} os={platformInfo.os} settings={settings} onSaveSettings={onSaveSettings} />

              {pro && (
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
                  {intelKeys.map((key) => {
                    const name = KEY_NAME[key.id];
                    if (confirmRemove === key.id) {
                      return (
                        <FormRow
                          key={key.id}
                          title={`移除 ${name} 密钥？`}
                          subtitle={`只删除本机保存的 ${name} 密钥，后续巡检会跳过该来源；已有检测记录不受影响。`}
                          icon={
                            <IconTile tone="bg-amber-500">
                              <KeyRound className="h-[14px] w-[14px]" />
                            </IconTile>
                          }
                        >
                          <button
                            type="button"
                            disabled={savingKey !== null}
                            onClick={() => setConfirmRemove(null)}
                            className="lg-glass-pill inline-flex h-[var(--control-md)] shrink-0 items-center whitespace-nowrap rounded-[var(--radius-control)] px-3 text-[12px] font-medium text-[var(--ink-primary)] disabled:opacity-40"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            aria-label={`确认移除 ${name} 密钥`}
                            disabled={savingKey !== null}
                            onClick={() => {
                              setConfirmRemove(null);
                              void saveKey(key.id, "");
                            }}
                            className="inline-flex h-[var(--control-md)] shrink-0 items-center whitespace-nowrap rounded-[var(--radius-control)] border border-[var(--sys-hairline)] bg-[var(--sys-well)] px-3 text-[12px] font-medium text-[var(--state-error)] transition-colors hover:bg-[color-mix(in_srgb,var(--state-error)_10%,transparent)] disabled:opacity-40"
                          >
                            {savingKey === key.id ? "正在移除…" : "确认移除"}
                          </button>
                        </FormRow>
                      );
                    }
                    return (
                      <FormRow
                        key={key.id}
                        title={`${name} API Key`}
                        subtitle={savedFlash && savedKey === key.id ? "已保存" : key.configured ? "已配置" : "可选 · 未配置"}
                        icon={
                          <IconTile tone="bg-zinc-500">
                            <KeyRound className="h-[14px] w-[14px]" />
                          </IconTile>
                        }
                      >
                        <input
                          type="password"
                          aria-label={`${name} API Key`}
                          disabled={savingKey !== null}
                          value={key.input}
                          onChange={(e) => key.setInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.nativeEvent.isComposing && key.input.trim()) void saveKey(key.id, key.input);
                          }}
                          placeholder={key.configured ? "输入新 Key 覆盖" : "粘贴 Key"}
                          className="ui-field w-[200px] min-w-0 font-code text-[12px]"
                        />
                        <button
                          type="button"
                          aria-label={`保存 ${name} 密钥`}
                          onClick={() => void saveKey(key.id, key.input)}
                          disabled={savingKey !== null || !key.input.trim()}
                          className="lg-cta inline-flex h-[var(--control-md)] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[var(--radius-control)] px-3 text-[12px] font-medium disabled:opacity-40"
                        >
                          {savingKey === key.id && <Loader2 className="h-3 w-3 animate-spin" />}
                          {savingKey === key.id ? "保存中…" : "保存密钥"}
                        </button>
                        {key.configured && (
                          <button
                            type="button"
                            aria-label={`移除 ${name} 密钥`}
                            onClick={() => setConfirmRemove(key.id)}
                            disabled={savingKey !== null}
                            className="inline-flex h-[var(--control-md)] shrink-0 items-center whitespace-nowrap rounded-[var(--radius-control)] px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-hover hover:text-[var(--state-error)] disabled:opacity-40"
                          >
                            移除密钥
                          </button>
                        )}
                      </FormRow>
                    );
                  })}
                </FormSection>
              )}
            </SettingsGroup>

            <SettingsGroup id="agents" title="接入与快捷键" register={register}>
              <FormSection title="AI Agent 接入" footer="用自然语言控制线路、排查 DNS / IPv6 泄露与管理 Fake-IP 白名单。">
                <button
                  type="button"
                  onClick={openAiBridge}
                  aria-busy={aiLoading || undefined}
                  className="ui-row ui-row-iconed flex min-h-[54px] w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-hover aria-busy:cursor-progress"
                >
                  <IconTile tone="bg-emerald-500">
                    {aiLoading ? (
                      <Loader2 className="h-[15px] w-[15px] animate-spin" />
                    ) : (
                      <span className="text-[11px] font-bold leading-none tracking-[-0.04em]">AI</span>
                    )}
                  </IconTile>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-[var(--ink-primary)]">
                      {aiLoading ? "正在打开 AI 接入…" : "接入 AI Agent"}
                    </span>
                    <span className="mt-0.5 block truncate text-[12px] text-[var(--ink-muted)]">
                      支持 Antigravity、OpenCode、Claude、Codex、Cursor 及任意 MCP 客户端
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" />
                </button>
              </FormSection>

              {pro && (
                <>
                  <ShortcutSection
                    enabled={Boolean(settings.globalShortcuts)}
                    mac={platformInfo.os === "macos"}
                    onChange={(globalShortcuts) => void onSaveSettings({ globalShortcuts })}
                  />

                  <FormSection title="自动导入" footer="自动导入此目录中的节点交接文件。">
                    <FormRow
                      title="收件箱目录"
                      icon={
                        <IconTile tone="bg-sky-500">
                          <FolderSync className="h-[15px] w-[15px]" />
                        </IconTile>
                      }
                    >
                      <span className="max-w-[340px] select-text truncate font-code text-[12px] text-[var(--ink-secondary)]" title={settings.inboxDir}>
                        {settings.inboxDir}
                      </span>
                    </FormRow>
                  </FormSection>
                </>
              )}
            </SettingsGroup>

            <SettingsGroup id="updates" title="更新与备份" register={register}>
              <SoftwareUpdateSection
                stage={updateStage}
                releaseInfo={releaseInfo}
                progressPct={progressPct}
                downloadedBytes={downloadedBytes}
                totalBytes={totalBytes}
                bytesPerSec={bytesPerSec}
                stageDetail={stageDetail}
                error={updateError}
                autoCheck={settings.autoCheckUpdates}
                onToggleAutoCheck={(autoCheckUpdates) => onSaveSettings({ autoCheckUpdates })}
                onCheck={onCheckUpdate}
                onInstall={onInstallUpdate}
                onOpenOverlay={onOpenUpdateOverlay}
              />

              {pro && <BackupSection onToast={onToast} />}
            </SettingsGroup>
          </div>
        </div>
      </div>
      {savedFlash && savedKey && (
        <span role="status" className="sr-only">
          {KEY_NAME[savedKey]} 密钥已保存
        </span>
      )}
      {aiLoaded && (
        <Suspense fallback={null}>
          <AiBridgeModal open={aiOpen} onClose={() => setAiOpen(false)} onToast={onToast} onLoaded={handleAiLoaded} />
        </Suspense>
      )}
    </div>
  );
};
