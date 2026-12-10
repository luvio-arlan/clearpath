import React, { useCallback, useEffect, useState } from "react";
import { Bot, Check, Copy, Loader2, Sparkles, X } from "lucide-react";
import { api, isTauriRuntime } from "../lib/tauri";
import { copyText } from "../lib/clipboard";
import { useTransientFlag } from "../hooks/useTransientFlag";
import type { AiBridgeStatus } from "../types/engine";
import { AnimatedModal } from "./AnimatedModal";
import { FormRow, FormSection, IconTile, Switch } from "./ui/Controls";

const PREVIEW: AiBridgeStatus = {
  enabled: false,
  listening: true,
  command: "/Applications/Clearpath.app/Contents/MacOS/clearpath",
  args: ["--mcp"],
  tools: ["get_status", "set_mode", "list_proxies", "select_proxy", "test_latency", "update_config", "add_rules", "check_exit"],
  agents: [
    { id: "claude-code", name: "Claude Code", detected: true, installed: false, configPath: "~/.claude.json" },
    { id: "codex", name: "Codex CLI", detected: true, installed: false, configPath: "~/.codex/config.toml" },
    { id: "cursor", name: "Cursor", detected: true, installed: false, configPath: "~/.cursor/mcp.json" },
    { id: "claude-desktop", name: "Claude Desktop", detected: false, installed: false, configPath: "claude_desktop_config.json" },
  ],
};

const PROMPTS = ["帮我切到延迟最低的美国线路", "让 Netflix 走日本，B 站直连", "检查 Claude 的出口 IP 干不干净", "视频会议卡，帮我调成兼容模式"];

export function mcpSnippet(status: AiBridgeStatus): string {
  return JSON.stringify({ mcpServers: { clearpath: { command: status.command, args: status.args } } }, null, 2);
}

export const AiBridgePanel: React.FC<{ onToast: (msg: string) => void }> = ({ onToast }) => {
  const [status, setStatus] = useState<AiBridgeStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, flashCopied] = useTransientFlag(1600);

  const refresh = useCallback(async () => {
    setStatus(isTauriRuntime() ? await api.aiBridgeStatus() : PREVIEW);
  }, []);

  useEffect(() => {
    void refresh().catch(() => onToast("读取 AI 接管状态失败"));
  }, [onToast, refresh]);

  const run = async (key: string, task: () => Promise<string | void>) => {
    setBusy(key);
    try {
      const msg = await task();
      if (msg) onToast(msg);
      await refresh();
    } catch (e) {
      onToast(typeof e === "string" ? e : "操作失败");
    } finally {
      setBusy(null);
    }
  };

  if (!status) {
    return <div className="line-skeleton h-[220px] rounded-2xl bg-fill" />;
  }

  const setEnabled = (on: boolean) =>
    run("toggle", async () => {
      if (isTauriRuntime()) await api.aiBridgeSetEnabled(on);
      else PREVIEW.enabled = on;
      return on ? "已允许 AI 助手调整澄径" : "已关闭 AI 接管";
    });
  const install = (id: string, name: string, on: boolean) =>
    run(id, async () => {
      if (!isTauriRuntime()) {
        PREVIEW.agents = PREVIEW.agents.map((a) => (a.id === id ? { ...a, installed: on } : a));
        PREVIEW.enabled = PREVIEW.enabled || on;
        return `预览模式：${on ? "已接入" : "已移除"} ${name}`;
      }
      return on ? api.aiBridgeInstall(id) : api.aiBridgeUninstall(id);
    });

  return (
    <div className="flex flex-col gap-4">
      <FormSection footer={`开放 ${status.tools.length} 个工具：查看状态、开关代理、切模式与线路、测速、管理订阅、改内核偏好与规则、检测出口。仅本机可调用，关闭即失效。`}>
        <FormRow
          title="允许 AI 助手调整澄径"
          subtitle={status.enabled ? "已开启 · 接入的 Agent 可直接调用澄径工具" : "开启后，Claude Code、Codex 等可帮你精细化调整"}
          icon={<IconTile tone="bg-violet-500"><Bot className="h-[15px] w-[15px]" /></IconTile>}
        >
          {busy === "toggle" && <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-400" />}
          <Switch label="允许 AI 接管" checked={status.enabled} onChange={(on) => void setEnabled(on)} disabled={busy !== null} />
        </FormRow>
      </FormSection>

      <FormSection title="一键接入本机 Agent" accessory={<span className="text-[11.5px] text-zinc-500">接入后重启该 Agent 生效</span>}>
        {status.agents.map((a) => (
          <div key={a.id} className={`ui-row flex h-[52px] items-center gap-3 px-3.5 ${a.detected || a.installed ? "" : "opacity-60"}`}>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] text-zinc-100">{a.name}</span>
              <span className="block truncate text-[11.5px] text-zinc-500" title={a.configPath}>
                {a.installed ? "已接入" : a.detected ? "已检测到" : "未检测到"} · {a.configPath}
              </span>
            </span>
            {a.installed ? (
              <>
                <span className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-emerald-500/12 px-2.5 text-[11.5px] font-medium text-emerald-300">
                  <Check className="h-3 w-3" strokeWidth={2.6} />
                  已接入
                </span>
                <button
                  type="button"
                  aria-label={`从 ${a.name} 移除`}
                  disabled={busy !== null}
                  onClick={() => void install(a.id, a.name, false)}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-hover hover:text-zinc-200 disabled:opacity-40"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void install(a.id, a.name, true)}
                className={`${a.detected ? "lg-cta" : "lg-glass-pill text-zinc-200"} inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium disabled:opacity-40`}
              >
                {busy === a.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                一键接入
              </button>
            )}
          </div>
        ))}
        <div className="ui-row flex h-[52px] items-center gap-3 px-3.5">
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] text-zinc-100">其他 MCP 客户端</span>
            <span className="block truncate font-mono-num text-[11.5px] text-zinc-500" title={status.command}>
              {status.command} {status.args.join(" ")}
            </span>
          </span>
          <button
            type="button"
            onClick={() => void copyText(mcpSnippet(status)).then((ok) => (ok ? flashCopied() : onToast("复制失败")))}
            className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium text-zinc-200"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? "已复制" : "复制配置"}
          </button>
        </div>
      </FormSection>

      <section className="glass-card rounded-2xl px-4 py-3">
        <div className="text-[12px] font-semibold text-zinc-300">接入后可以这样说</div>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {PROMPTS.map((p) => (
            <span key={p} className="inline-flex h-6 items-center whitespace-nowrap rounded-full bg-fill px-2.5 text-[11.5px] text-zinc-300">
              {p}
            </span>
          ))}
        </div>
      </section>
    </div>
  );
};

export const AiBridgeModal: React.FC<{ open: boolean; onClose: () => void; onToast: (msg: string) => void }> = ({ open, onClose, onToast }) => (
  <AnimatedModal open={open} onClose={onClose} aria-label="AI 接管" panelClassName="max-w-[620px]">
    <div className="mb-4 flex items-start justify-between gap-3">
      <div>
        <div className="text-[15px] font-semibold text-zinc-100">AI 接管</div>
        <div className="mt-0.5 text-[12px] text-zinc-500">把澄径交给你的 AI 助手，用一句话完成专业调优</div>
      </div>
      <button type="button" aria-label="关闭" onClick={onClose} className="rounded-lg p-1 text-zinc-400 transition hover:bg-hover hover:text-zinc-100">
        <X className="h-4 w-4" />
      </button>
    </div>
    {open && <AiBridgePanel onToast={onToast} />}
  </AnimatedModal>
);
