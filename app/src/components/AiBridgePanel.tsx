import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Copy, Loader2, RotateCw, X } from "lucide-react";
import { api, isTauriRuntime } from "../lib/tauri";
import { copyText } from "../lib/clipboard";
import { useTransientFlag } from "../hooks/useTransientFlag";
import type { AiAgentInfo, AiBridgeStatus } from "../types/engine";
import { AnimatedModal } from "./AnimatedModal";
import { AiBrandIcon } from "./AiBrandIcon";
import { Switch } from "./ui/Controls";

const PREVIEW: AiBridgeStatus = {
  enabled: false,
  listening: true,
  command: "/Applications/Clearpath.app/Contents/MacOS/clearpath",
  args: ["--mcp"],
  tools: ["get_status", "set_mode", "list_proxies", "select_proxy", "test_latency", "update_config", "add_rules", "check_exit"],
  agents: [
    { id: "claude-code", name: "Claude Code", detected: true, installed: true, configPath: "~/.claude.json" },
    { id: "claude-desktop", name: "Claude Desktop", detected: true, installed: false, configPath: "claude_desktop_config.json" },
    { id: "codex", name: "Codex CLI", detected: false, installed: false, configPath: "~/.codex/config.toml" },
    { id: "cursor", name: "Cursor", detected: true, installed: false, configPath: "~/.cursor/mcp.json" },
    { id: "gemini-cli", name: "Gemini CLI", detected: true, installed: false, configPath: "~/.gemini/settings.json" },
  ],
};

const PROMPTS = ["切到延迟最低的美国线路", "让 Netflix 走日本，B 站直连", "检查 Claude 的出口 IP 干不干净"];

const BRAND: Record<string, string> = { "claude-code": "claude", "claude-desktop": "claude", codex: "openai", "gemini-cli": "gemini" };
const MONO: Record<string, string> = { cursor: "bg-zinc-900 text-white", vscode: "bg-sky-600 text-white", windsurf: "bg-teal-600 text-white" };

export function mcpSnippet(status: AiBridgeStatus): string {
  return JSON.stringify({ mcpServers: { clearpath: { command: status.command, args: status.args } } }, null, 2);
}

export function planAgentChanges(agents: AiAgentInfo[], selected: ReadonlySet<string>) {
  return {
    add: agents.filter((a) => selected.has(a.id) && !a.installed),
    remove: agents.filter((a) => !selected.has(a.id) && a.installed),
  };
}

const AgentLogo: React.FC<{ id: string; name: string }> = ({ id, name }) => (
  <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] ${MONO[id] ?? "lg-hover-tile"}`}>
    {BRAND[id] ? <AiBrandIcon brand={BRAND[id]} className="h-[18px] w-[18px]" /> : <span className="text-[14px] font-semibold">{name.charAt(0)}</span>}
  </span>
);

const AgentCard: React.FC<{ agent: AiAgentInfo; selected: boolean; disabled: boolean; onToggle: () => void }> = ({ agent, selected, disabled, onToggle }) => (
  <button
    type="button"
    role="checkbox"
    aria-checked={selected}
    disabled={disabled}
    onClick={onToggle}
    title={agent.configPath}
    className={`glass-card glass-card-hover relative flex h-[92px] min-w-0 flex-col justify-center gap-2.5 rounded-2xl px-3.5 text-left transition disabled:opacity-60 ${
      selected ? "ring-[1.5px] ring-inset ring-emerald-500/60" : ""
    }`}
  >
    <span
      aria-hidden
      className={`absolute right-3 top-3 flex h-[18px] w-[18px] items-center justify-center rounded-full transition ${
        selected ? "bg-emerald-500 text-white" : "border border-hairline bg-well"
      }`}
    >
      {selected && <Check className="h-3 w-3" strokeWidth={3} />}
    </span>
    <AgentLogo id={agent.id} name={agent.name} />
    <span className="min-w-0">
      <span className="block truncate text-[13px] font-medium text-zinc-100">{agent.name}</span>
      <span className={`block truncate text-[11.5px] ${agent.installed ? "text-emerald-400" : "text-zinc-500"}`}>{agent.installed ? "已接入" : "未接入"}</span>
    </span>
  </button>
);

export const AiBridgePanel: React.FC<{ onToast: (msg: string) => void; onDone: () => void }> = ({ onToast, onDone }) => {
  const [status, setStatus] = useState<AiBridgeStatus | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<"toggle" | "apply" | "scan" | null>(null);
  const [copied, flashCopied] = useTransientFlag(1600);

  const scan = useCallback(async () => {
    const next = isTauriRuntime() ? await api.aiBridgeStatus() : { ...PREVIEW, agents: [...PREVIEW.agents] };
    setStatus(next);
    setSelected(new Set(next.agents.filter((a) => a.detected || a.installed).map((a) => a.id)));
  }, []);

  useEffect(() => {
    void scan().catch(() => onToast("读取 AI 接管状态失败"));
  }, [onToast, scan]);

  const agents = useMemo(() => (status?.agents ?? []).filter((a) => a.detected || a.installed), [status]);
  const plan = useMemo(() => planAgentChanges(agents, selected), [agents, selected]);

  if (!status) return <div className="line-skeleton h-[300px] rounded-2xl bg-fill" />;

  const run = async (key: "toggle" | "apply" | "scan", task: () => Promise<void>) => {
    setBusy(key);
    try {
      await task();
    } catch (e) {
      onToast(typeof e === "string" ? e : "操作失败");
    } finally {
      setBusy(null);
    }
  };

  const setEnabled = (on: boolean) =>
    run("toggle", async () => {
      if (isTauriRuntime()) await api.aiBridgeSetEnabled(on);
      else PREVIEW.enabled = on;
      setStatus({ ...status, enabled: on });
      onToast(on ? "AI 助手可以调整澄径了" : "已暂停 AI 接管");
    });

  const apply = () =>
    run("apply", async () => {
      for (const a of plan.add) {
        if (isTauriRuntime()) await api.aiBridgeInstall(a.id);
        else PREVIEW.agents = PREVIEW.agents.map((x) => (x.id === a.id ? { ...x, installed: true } : x));
      }
      for (const a of plan.remove) {
        if (isTauriRuntime()) await api.aiBridgeUninstall(a.id);
        else PREVIEW.agents = PREVIEW.agents.map((x) => (x.id === a.id ? { ...x, installed: false } : x));
      }
      if (!isTauriRuntime() && plan.add.length > 0) PREVIEW.enabled = true;
      const names = plan.add.map((a) => a.name).join("、");
      onToast(plan.add.length > 0 ? `已接入 ${names}，重启后即可对它说话` : "已移除所选助手");
      await scan();
    });

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const changes = plan.add.length + plan.remove.length;
  const cta =
    changes === 0 ? "完成" : plan.remove.length === 0 ? `接入 ${plan.add.length} 个助手` : plan.add.length === 0 ? `移除 ${plan.remove.length} 个助手` : "应用更改";
  const anyInstalled = agents.some((a) => a.installed);

  return (
    <div className="flex flex-col gap-5">
      {anyInstalled && (
        <div className="glass-card flex h-12 items-center gap-3 rounded-2xl px-4">
          <span className={`h-2 w-2 shrink-0 rounded-full ${status.enabled ? "bg-emerald-400" : "bg-zinc-500"}`} />
          <span className="min-w-0 flex-1 truncate text-[13px] text-zinc-100">{status.enabled ? "AI 助手可以调整澄径" : "AI 接管已暂停"}</span>
          {busy === "toggle" && <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-400" />}
          <Switch label="允许 AI 接管" checked={status.enabled} onChange={(on) => void setEnabled(on)} disabled={busy !== null} />
        </div>
      )}

      <section className="flex flex-col gap-2.5">
        <div className="flex h-6 items-center justify-between gap-3">
          <h3 className="text-[13px] font-semibold text-zinc-200">{agents.length > 0 ? `本机发现 ${agents.length} 个 AI 助手` : "本机 AI 助手"}</h3>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void run("scan", scan)}
            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[12px] text-zinc-400 transition hover:bg-hover hover:text-zinc-100 disabled:opacity-50"
          >
            <RotateCw className={`h-3 w-3 ${busy === "scan" ? "animate-spin" : ""}`} />
            重新扫描
          </button>
        </div>
        {agents.length > 0 ? (
          <div className="grid grid-cols-3 gap-2">
            {agents.map((a) => (
              <AgentCard key={a.id} agent={a} selected={selected.has(a.id)} disabled={busy !== null} onToggle={() => toggle(a.id)} />
            ))}
          </div>
        ) : (
          <div className="glass-card flex h-[92px] flex-col items-center justify-center gap-1 rounded-2xl text-center">
            <span className="text-[13px] text-zinc-200">没有发现 AI 助手</span>
            <span className="text-[12px] text-zinc-500">安装 Claude Code、Codex、Cursor 等后重新扫描</span>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2.5">
        <h3 className="text-[13px] font-semibold text-zinc-200">接入后，直接对它说</h3>
        <div className="flex flex-col gap-1.5">
          {PROMPTS.map((p) => (
            <div key={p} className="lg-hover-tile flex h-9 items-center rounded-xl px-3.5 text-[12.5px] text-zinc-300">
              <span className="truncate">“{p}”</span>
            </div>
          ))}
        </div>
      </section>

      <div className="flex items-center justify-between gap-3 border-t border-hairline pt-4">
        <button
          type="button"
          title={`${status.command} ${status.args.join(" ")}`}
          onClick={() => void copyText(mcpSnippet(status)).then((ok) => (ok ? flashCopied() : onToast("复制失败")))}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 text-[12.5px] text-zinc-400 transition hover:bg-hover hover:text-zinc-100"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? "已复制 MCP 配置" : "其他客户端？复制 MCP 配置"}
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => (changes === 0 ? onDone() : void apply())}
          className="lg-cta inline-flex h-9 min-w-[120px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-4 text-[13px] font-medium disabled:opacity-50"
        >
          {busy === "apply" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {cta}
        </button>
      </div>
    </div>
  );
};

export const AiBridgeModal: React.FC<{ open: boolean; onClose: () => void; onToast: (msg: string) => void }> = ({ open, onClose, onToast }) => (
  <AnimatedModal open={open} onClose={onClose} aria-label="AI 接管" panelClassName="max-w-[600px]">
    <div className="mb-5 flex items-start justify-between gap-3">
      <div>
        <div className="text-[17px] font-semibold tracking-[-0.01em] text-zinc-100">AI 接管</div>
        <div className="mt-1 text-[12.5px] text-zinc-500">选择要接入的助手，之后用一句话调整代理</div>
      </div>
      <button type="button" aria-label="关闭" onClick={onClose} className="rounded-lg p-1 text-zinc-400 transition hover:bg-hover hover:text-zinc-100">
        <X className="h-4 w-4" />
      </button>
    </div>
    {open && <AiBridgePanel onToast={onToast} onDone={onClose} />}
  </AnimatedModal>
);
