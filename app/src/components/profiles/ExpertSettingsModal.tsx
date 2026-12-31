import { configLimitError } from "../../lib/configLimits";
import type React from "react";
import { useEffect, useState } from "react";
import { Cable, FileCode2, Network, Save, ShieldCheck, Waypoints, X } from "lucide-react";
import type { CustomConfig } from "../../types/subscription";
import { parseMixedPort, parseMultilineText } from "../../lib/subscription";
import { AnimatedModal, ConfirmModal } from "../AnimatedModal";
import { FormRow, FormSection, SegmentedControl, Switch } from "../ui/Controls";

type Section = "entry" | "leak" | "dns" | "tun" | "yaml";

const SECTIONS: ReadonlyArray<{ id: Section; label: string; icon: React.ReactNode }> = [
  { id: "entry", label: "入口与连接", icon: <Cable className="h-4 w-4" /> },
  { id: "leak", label: "防泄露", icon: <ShieldCheck className="h-4 w-4" /> },
  { id: "dns", label: "DNS", icon: <Network className="h-4 w-4" /> },
  { id: "tun", label: "TUN 网卡", icon: <Waypoints className="h-4 w-4" /> },
  { id: "yaml", label: "附加 YAML", icon: <FileCode2 className="h-4 w-4" /> },
];

const FINGERPRINTS = ["chrome", "safari", "firefox", "random"] as const;
const pickFp = (v: string) => ((FINGERPRINTS as readonly string[]).includes(v) ? (v as (typeof FINGERPRINTS)[number]) : "chrome");
const pickStack = (v: string) => (v === "system" || v === "gvisor" ? v : "mixed");
const TEXTAREA = "w-full rounded-xl border border-hairline bg-well p-2.5 font-mono-num text-[11.5px] text-zinc-200 outline-none focus:border-emerald-500/50";

interface ExpertSettingsModalProps {
  open: boolean;
  config: CustomConfig;
  savedConfig: CustomConfig;
  saving: boolean;
  dirty: boolean;
  onClose: () => void;
  onChange: (next: CustomConfig) => void;
  onCommit: (next: CustomConfig) => void;
  onSave: () => Promise<boolean>;
  onResetDraft: () => void;
}

export const ExpertSettingsModal: React.FC<ExpertSettingsModalProps> = ({
  open,
  config,
  savedConfig,
  saving,
  dirty,
  onClose,
  onChange,
  onCommit,
  onSave,
  onResetDraft,
}) => {
  const [discardOpen, setDiscardOpen] = useState(false);
  const [section, setSection] = useState<Section>("entry");
  const [portText, setPortText] = useState(() => String(config.mixedPort));
  const [dnsText, setDnsText] = useState<{ directDns: string; proxyDns: string }>(() => ({
    directDns: config.directDns.join("\n"),
    proxyDns: config.proxyDns.join("\n"),
  }));
  // biome-ignore lint/correctness/useExhaustiveDependencies: open 是触发条件，每次打开都从配置重新同步未改动的输入
  useEffect(() => {
    if (!dirty) {
      setPortText(String(config.mixedPort));
      setDnsText({ directDns: config.directDns.join("\n"), proxyDns: config.proxyDns.join("\n") });
    }
  }, [open, dirty, config.mixedPort, config.directDns, config.proxyDns]);
  const limitError = configLimitError(config);
  const invalidPort = parseMixedPort(portText) === null;
  const draft = (partial: Partial<CustomConfig>) => onChange({ ...config, ...partial });
  const live = (partial: Partial<CustomConfig>) => {
    onCommit({ ...savedConfig, ...partial });
    if (dirty) onChange({ ...config, ...partial });
  };
  const close = () => {
    if (saving) return;
    if (dirty || invalidPort) setDiscardOpen(true);
    else onClose();
  };

  return (
    <>
      <AnimatedModal open={open} onClose={close} aria-label="高级设置" panelClassName="max-w-[760px] !p-0 !overflow-hidden">
        <div className="flex h-[min(560px,80vh)]">
          <nav className="flex w-[168px] shrink-0 flex-col gap-0.5 border-r border-hairline p-3">
            <div className="mb-2 px-2 text-[14px] font-semibold text-zinc-100">高级设置</div>
            {SECTIONS.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-current={section === s.id ? "page" : undefined}
                onClick={() => setSection(s.id)}
                className={`flex h-9 items-center gap-2.5 rounded-[10px] px-2.5 text-left text-[12.5px] transition-colors ${
                  section === s.id ? "lg-nav-active font-medium text-zinc-100" : "text-zinc-300 hover:bg-hover"
                }`}
              >
                <span className={section === s.id ? "text-emerald-400" : "text-zinc-400"}>{s.icon}</span>
                {s.label}
              </button>
            ))}
            <p className="mt-auto px-2 text-[11px] leading-relaxed text-zinc-500">开关即时保存。修改输入框后，请点「应用」。</p>
          </nav>

          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-hairline px-4">
              <span className="text-[13px] font-semibold text-zinc-200">{SECTIONS.find((s) => s.id === section)?.label}</span>
              <button
                type="button"
                aria-label="关闭"
                disabled={saving}
                onClick={close}
                className="rounded-lg p-1 text-zinc-400 transition hover:bg-hover hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <fieldset disabled={saving} key={section} className="animate-modal-tab min-h-0 min-w-0 flex-1 overflow-y-auto p-4">
              {section === "entry" && (
                <FormSection footer="混合端口同时提供 HTTP 与 SOCKS5 服务。">
                  <FormRow title="本地混合端口" subtitle="改动后需点「应用」">
                    <input
                      type="text"
                      inputMode="numeric"
                      aria-invalid={invalidPort}
                      aria-describedby={invalidPort ? "port-error" : undefined}
                      aria-label="混合端口"
                      value={portText}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setPortText(raw);
                        const num = parseMixedPort(raw);
                        if (num !== null) draft({ mixedPort: num });
                      }}
                      className="ui-field w-[100px] text-right font-mono-num text-[12px]"
                    />
                  </FormRow>
                  <FormRow title="TLS 客户端指纹" subtitle="伪装成常见浏览器的握手特征">
                    <SegmentedControl
                      label="TLS 客户端指纹"
                      size="sm"
                      value={pickFp(config.clientFingerprint)}
                      options={[
                        { id: "chrome", label: "Chrome" },
                        { id: "safari", label: "Safari" },
                        { id: "firefox", label: "Firefox" },
                        { id: "random", label: "随机" },
                      ]}
                      onChange={(clientFingerprint) => live({ clientFingerprint })}
                    />
                  </FormRow>
                  <FormRow title="TCP 并发建连" subtitle="同时尝试多个 IP，加快首次打开网页">
                    <Switch label="TCP 并发建连" checked={config.tcpConcurrent} onChange={(tcpConcurrent) => live({ tcpConcurrent })} />
                  </FormRow>
                  <FormRow title="进程规则识别" subtitle="仅当规则里用到 PROCESS-NAME 时需要">
                    <Switch label="进程识别" checked={config.findProcessMode !== "off"} onChange={(on) => live({ findProcessMode: on ? "strict" : "off" })} />
                  </FormRow>
                </FormSection>
              )}

              {section === "leak" && (
                <FormSection footer="实际出口受接管方式与分流规则影响，可在「泄露检测」中核对。">
                  <FormRow title="禁用 IPv6" subtitle="避免 IPv6 直连绕过代理暴露真实地址">
                    <Switch label="禁用 IPv6" checked={!config.ipv6} onChange={(off) => live({ ipv6: !off })} />
                  </FormRow>
                  <FormRow title="拦截 QUIC (UDP/443)" subtitle="迫使浏览器改走 TCP，分流更准确">
                    <Switch label="拦截 QUIC" checked={config.blockQuic} onChange={(blockQuic) => live({ blockQuic })} />
                  </FormRow>
                  <FormRow title="域名嗅探" subtitle="从流量中识别域名，TUN 模式下分流更精确">
                    <Switch label="域名嗅探" checked={config.snifferEnable} onChange={(snifferEnable) => live({ snifferEnable })} />
                  </FormRow>
                </FormSection>
              )}

              {section === "dns" && (
                <div className="flex flex-col gap-4">
                  <FormSection>
                    <FormRow title="内置防泄露 DNS" subtitle="由内核处理接管范围内的 DNS 请求">
                      <Switch label="启用内置 DNS" checked={config.dnsEnable} onChange={(dnsEnable) => live({ dnsEnable })} />
                    </FormRow>
                    {config.dnsEnable && (
                      <FormRow title="解析模式" subtitle="fake-ip 更快更防泄露；redir-host 兼容性更好">
                        <SegmentedControl
                          label="DNS 增强模式"
                          size="sm"
                          value={config.dnsEnhancedMode === "redir-host" ? "redir-host" : "fake-ip"}
                          options={[
                            { id: "fake-ip", label: "fake-ip" },
                            { id: "redir-host", label: "redir-host" },
                          ]}
                          onChange={(dnsEnhancedMode) => live({ dnsEnhancedMode })}
                        />
                      </FormRow>
                    )}
                  </FormSection>
                  {config.dnsEnable && (
                    <div className="grid grid-cols-2 gap-3">
                      {(
                        [
                          ["国内直连 DNS", "directDns"],
                          ["海外代理 DNS", "proxyDns"],
                        ] as const
                      ).map(([label, key]) => (
                        <label key={key} className="block">
                          <span className="mb-1 block px-1 text-[11.5px] font-medium text-zinc-400">{label}（每行一个）</span>
                          <textarea
                            rows={4}
                            value={dnsText[key]}
                            onChange={(e) => {
                              const raw = e.target.value;
                              setDnsText((prev) => ({ ...prev, [key]: raw }));
                              draft({ [key]: parseMultilineText(raw) });
                            }}
                            className={TEXTAREA}
                          />
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {section === "tun" && (
                <FormSection footer="遇到个别应用断流时可尝试切换协议栈；mixed 兼顾性能与兼容。">
                  <FormRow title="TUN 协议栈" subtitle={config.tunEnable ? "虚拟网卡按路由设置接管流量" : "当前未启用 TUN，修改将在启用后生效"}>
                    <SegmentedControl
                      label="TUN 协议栈"
                      size="sm"
                      value={pickStack(config.tunStack)}
                      options={[
                        { id: "mixed", label: "mixed" },
                        { id: "system", label: "system" },
                        { id: "gvisor", label: "gvisor" },
                      ]}
                      onChange={(tunStack) => live({ tunStack })}
                    />
                  </FormRow>
                </FormSection>
              )}

              {section === "yaml" && (
                <label className="block">
                  <span className="mb-1.5 block px-1 text-[11.5px] text-zinc-400">按 Mihomo 语法追加或覆盖顶层字段，例如 hosts、rule-providers。</span>
                  <textarea
                    rows={12}
                    aria-label="附加 YAML"
                    aria-invalid={!!limitError?.includes("YAML")}
                    aria-describedby={!invalidPort && limitError?.includes("YAML") ? "limit-error" : undefined}
                    value={config.extraYaml}
                    onChange={(e) => draft({ extraYaml: e.target.value })}
                    placeholder={"hosts:\n  my.local: 192.168.1.10"}
                    className={TEXTAREA}
                  />
                </label>
              )}
            </fieldset>

            {(dirty || invalidPort || saving) && (
              <div className="flex h-14 shrink-0 items-center justify-end gap-2 border-t border-hairline px-4">
                {(invalidPort || limitError) && (
                  <span id={invalidPort ? "port-error" : "limit-error"} role="alert" className="mr-auto text-[12px] text-[var(--state-error)]">
                    {invalidPort ? "混合端口应为 1 到 65535 的十进制整数" : limitError}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setPortText(String(savedConfig.mixedPort));
                    onResetDraft();
                  }}
                  disabled={saving}
                  className="lg-glass-pill h-8 rounded-full px-3 text-[12px] font-medium text-zinc-300 disabled:opacity-40"
                >
                  撤销
                </button>
                <button
                  type="button"
                  onClick={() => void onSave()}
                  disabled={saving || invalidPort || !!limitError || !dirty}
                  className="lg-cta inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium disabled:opacity-40"
                >
                  <Save className="h-3.5 w-3.5" />
                  {saving ? "应用中…" : "应用"}
                </button>
              </div>
            )}
          </div>
        </div>
      </AnimatedModal>
      <ConfirmModal
        open={open && discardOpen}
        title="放弃未应用的修改？"
        message="关闭后会放弃输入框里的修改，已经生效的开关设置会保留。"
        confirmLabel="放弃修改"
        cancelLabel="继续编辑"
        danger
        onConfirm={() => {
          onResetDraft();
          onClose();
        }}
        onClose={() => setDiscardOpen(false)}
      />
    </>
  );
};
