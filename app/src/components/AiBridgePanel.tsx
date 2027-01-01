import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Copy, Loader2, RotateCw, Terminal, X } from "lucide-react";
import { reportError } from "../lib/report";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import { copyText } from "../lib/clipboard";
import { useTransientFlag } from "../hooks/useTransientFlag";
import type { AiAgentInfo, AiBridgeStatus } from "../types/engine";
import { AnimatedModal, ConfirmModal } from "./AnimatedModal";
import { AiBrandIcon } from "./AiBrandIcon";
import { SegmentedControl, Switch } from "./ui/Controls";

type ModalTab = "agents" | "manual";
type SnippetKind = "json" | "opencode" | "toml" | "cli";

const PREVIEW: AiBridgeStatus = {
  enabled: true,
  writeUntilMs: null,
  checkpoint: null,
  listening: true,
  command: "/Applications/Clearpath.app/Contents/MacOS/clearpath",
  args: ["--mcp"],
  tools: Array.from({ length: 32 }, (_, i) => `tool_${i}`),
  agents: [
    { id: "antigravity", name: "Antigravity", detected: true, installed: true, configPath: "~/.gemini/config/mcp_config.json" },
    { id: "opencode", name: "OpenCode", detected: true, installed: false, configPath: "~/.config/opencode/opencode.json" },
    { id: "claude-code", name: "Claude Code", detected: true, installed: false, configPath: "~/.claude.json" },
    { id: "codex", name: "Codex CLI", detected: false, installed: false, configPath: "~/.codex/config.toml" },
    { id: "cursor", name: "Cursor", detected: true, installed: false, configPath: "~/.cursor/mcp.json" },
    { id: "gemini-cli", name: "Gemini CLI", detected: true, installed: false, configPath: "~/.gemini/settings.json" },
  ],
};

const PROMPTS = [
  "运行 diagnose_network，说明依据和缺失的样本，先不要修改设置",
  "检查有没有 DNS / IPv6 泄露，有异常直接帮我修好",
  "测速切到最快的美国线路，并检查 Claude 出口纯净度",
];

const BRAND: Record<string, string> = {
  antigravity: "gemini",
  "claude-code": "claude",
  "claude-desktop": "claude",
  codex: "openai",
  "gemini-cli": "gemini",
};
const MONO: Record<string, string> = {
  opencode: "bg-emerald-600 text-white",
  cursor: "bg-zinc-900 text-white",
  vscode: "bg-sky-600 text-white",
  windsurf: "bg-teal-600 text-white",
  zed: "bg-indigo-600 text-white",
};

function mcpSnippet(status: AiBridgeStatus): string {
  return JSON.stringify({ mcpServers: { clearpath: { command: status.command, args: status.args } } }, null, 2);
}

function formatUniversalSnippet(status: AiBridgeStatus, kind: SnippetKind): string {
  if (kind === "opencode") {
    return JSON.stringify({ mcp: { clearpath: { type: "local", command: [status.command, ...status.args], enabled: true } } }, null, 2);
  }
  if (kind === "toml") {
    const escaped = status.command.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const args = status.args.map((a) => `"${a}"`).join(", ");
    return `[mcp_servers.clearpath]\ncommand = "${escaped}"\nargs = [${args}]`;
  }
  if (kind === "cli") {
    const cmd = status.command.includes(" ") ? `"${status.command}"` : status.command;
    return [cmd, ...status.args].join(" ");
  }
  return mcpSnippet(status);
}

function planAgentChanges(agents: AiAgentInfo[], selected: ReadonlySet<string>) {
  return {
    add: agents.filter((a) => selected.has(a.id) && !a.installed),
    remove: agents.filter((a) => !selected.has(a.id) && a.installed),
  };
}

const AgentLogo: React.FC<{ id: string; name: string }> = ({ id, name }) => (
  <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] ${MONO[id] ?? "lg-hover-tile"}`}>
    {BRAND[id] ? <AiBrandIcon brand={BRAND[id]} className="h-[16px] w-[16px]" /> : <span className="text-[13px] font-semibold">{name.charAt(0)}</span>}
  </span>
);

const AgentCard: React.FC<{ agent: AiAgentInfo; selected: boolean; disabled: boolean; onToggle: () => void }> = ({ agent, selected, disabled, onToggle }) => (
  // biome-ignore lint/a11y/useSemanticElements: 自绘复选控件：button 加 ARIA 角色，保留样式与键盘行为
  <button
    type="button"
    role="checkbox"
    aria-checked={selected}
    disabled={disabled}
    onClick={onToggle}
    title={agent.configPath}
    className={`glass-card glass-card-hover flex h-[60px] min-w-0 items-center gap-3 rounded-xl px-3 text-left transition disabled:opacity-60 ${
      selected ? "ring-[1.5px] ring-inset ring-emerald-500/60" : ""
    }`}
  >
    <AgentLogo id={agent.id} name={agent.name} />
    <span className="min-w-0 flex-1">
      <span className="block truncate text-[13px] font-medium text-zinc-100">{agent.name}</span>
      <span className={`block truncate text-[11.5px] ${agent.installed ? "text-emerald-400" : "text-zinc-500"}`}>
        {agent.installed ? "已接入" : agent.detected ? "未接入" : "未安装"}
      </span>
    </span>
    <span
      aria-hidden
      className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full transition ${
        selected ? "bg-emerald-500 text-white" : "border border-hairline bg-well"
      }`}
    >
      {selected && <Check className="h-3 w-3" strokeWidth={3} />}
    </span>
  </button>
);

const AccessControls: React.FC<{
  status: AiBridgeStatus;
  busy: boolean;
  grant: (on: boolean) => Promise<void>;
  undo: (checkpoint: string) => Promise<void>;
}> = ({ status, busy, grant, undo }) => {
  const [confirm, setConfirm] = useState<string | null>(null);
  return (
    <>
      {(status.enabled || status.checkpoint) && (
        <div className="flex shrink-0 items-center gap-3 px-5 pb-3 text-[12px]">
          {status.enabled && (
            <button
              type="button"
              className="rounded-lg bg-fill px-3 py-1.5 font-medium text-zinc-100 hover:bg-hover"
              disabled={busy}
              onClick={() => (status.writeUntilMs ? void grant(false) : setConfirm("grant"))}
            >
              {status.writeUntilMs ? "立即恢复只读" : "授权探测与写入 10 分钟"}
            </button>
          )}
          {status.checkpoint && (
            <button type="button" className="rounded-lg px-2 py-1.5 text-sky-400 hover:bg-hover" disabled={busy} onClick={() => setConfirm(status.checkpoint)}>
              撤销上次 AI 配置
            </button>
          )}
        </div>
      )}
      <ConfirmModal
        open={confirm !== null}
        title={confirm === "grant" ? "临时授权已接入的助手？" : "撤销上次 AI 配置修改？"}
        message={
          confirm === "grant"
            ? "接下来 10 分钟内，所有已接入的助手可主动探测、修改配置、切换线路、断开连接和运行 VPS 体检。仅最近一次自定义配置修改可撤销。"
            : "将重新校验并应用上次 AI 修改前的自定义配置。后续编辑不会被覆盖。"
        }
        confirmLabel={confirm === "grant" ? "授权 10 分钟" : "撤销配置"}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm === "grant") void grant(true);
          else if (confirm) void undo(confirm);
        }}
      />
    </>
  );
};

const AiBridgePanel: React.FC<{ onToast: (msg: string) => void; onDone: () => void }> = ({ onToast, onDone }) => {
  const [status, setStatus] = useState<AiBridgeStatus | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState<ModalTab>("agents");
  const [showAllAgents, setShowAllAgents] = useState(false);
  const [snippetKind, setSnippetKind] = useState<SnippetKind>("json");
  const [busy, setBusy] = useState<"toggle" | "apply" | "scan" | null>(null);
  const [copied, flashCopied] = useTransientFlag(1600);
  const [copiedPrompt, setCopiedPrompt] = useState<string | null>(null);

  const scan = useCallback(async () => {
    const next = isTauriRuntime() ? await api.aiBridgeStatus() : { ...PREVIEW, agents: [...PREVIEW.agents] };
    setStatus(next);
    setSelected(new Set(next.agents.filter((a) => a.installed).map((a) => a.id)));
  }, []);

  useEffect(() => {
    void scan().catch(() => onToast("读取 AI 接管状态失败"));
  }, [onToast, scan]);

  useEffect(() => {
    const expires = status?.writeUntilMs;
    if (!expires) return;
    const timer = window.setTimeout(
      () => setStatus((s) => (s?.writeUntilMs === expires ? { ...s, writeUntilMs: null } : s)),
      Math.max(0, expires - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [status?.writeUntilMs]);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const subscription = subscribeEvent<string>("cockpit://ai-bridge-changed", () => {
      void api
        .aiBridgeStatus()
        .then((s) => {
          if (active) setStatus(s);
        })
        .catch(() => onToast("刷新授权状态失败"));
    });
    return () => {
      active = false;
      void subscription.then((fn) => fn()).catch(reportError("agent.listener"));
    };
  }, [onToast]);

  const allAgents = useMemo(() => status?.agents ?? [], [status]);
  const detectedAgents = useMemo(() => allAgents.filter((a) => a.detected || a.installed), [allAgents]);
  const visibleAgents = showAllAgents || detectedAgents.length === 0 ? allAgents : detectedAgents;
  const plan = useMemo(() => planAgentChanges(allAgents, selected), [allAgents, selected]);

  if (!status) {
    return (
      <div className="p-5">
        <div className="line-skeleton h-[260px] rounded-2xl bg-fill" />
      </div>
    );
  }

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
      if (isTauriRuntime()) setStatus(await api.aiBridgeSetEnabled(on));
      else {
        PREVIEW.enabled = on;
        PREVIEW.writeUntilMs = null;
        setStatus({ ...status, enabled: on, writeUntilMs: null });
      }
      onToast(on ? "AI 网络专家通道已开启" : "已暂停 AI 接管");
    });

  const grant = (enabled: boolean) =>
    run("toggle", async () => {
      if (isTauriRuntime()) setStatus(await api.aiBridgeGrant(enabled));
      else {
        PREVIEW.writeUntilMs = enabled ? Date.now() + 600000 : null;
        setStatus({ ...status, writeUntilMs: PREVIEW.writeUntilMs });
      }
    });
  const undo = (checkpoint: string) =>
    run("toggle", async () => {
      setStatus(await api.aiBridgeUndo(checkpoint));
      onToast("已撤销最近一次 AI 配置修改");
    });
  const apply = () =>
    run("apply", async () => {
      try {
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
        onToast(plan.add.length > 0 ? `已接入 ${names}，重启或重载 MCP 后生效` : "已移除所选助手");
      } finally {
        await scan();
      }
    });

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const copyUniversal = async () => {
    const ok = await copyText(formatUniversalSnippet(status, snippetKind));
    if (!ok) {
      onToast("复制失败");
      return;
    }
    flashCopied();
    onToast(status.enabled ? "已复制配置，粘贴到 MCP 客户端即可调用" : "已复制配置。使用前请手动开启 AI 通道");
  };

  const changes = plan.add.length + plan.remove.length;
  const cta =
    changes === 0
      ? "完成"
      : plan.remove.length === 0
        ? `接入 ${plan.add.length} 个助手`
        : plan.add.length === 0
          ? `移除 ${plan.remove.length} 个助手`
          : "应用更改";
  const snippet = formatUniversalSnippet(status, snippetKind);

  return (
    <div className="flex max-h-[min(600px,84vh)] flex-col">
      <div className="flex shrink-0 items-center justify-between gap-3 px-5 pb-3 pt-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-zinc-100">AI Agent 接入</h2>
            <span className="inline-flex h-5 items-center gap-1.5 rounded-full bg-fill px-2 text-[11.5px] font-medium text-zinc-300">
              <span className={`h-1.5 w-1.5 rounded-full ${status.enabled ? "bg-emerald-400" : "bg-zinc-500"}`} />
              {status.tools.length} 项工具
            </span>
          </div>
          <p className="mt-0.5 truncate text-[12px] text-zinc-500">
            {!status.enabled
              ? "通道已关闭"
              : status.writeUntilMs
                ? `授权至 ${new Date(status.writeUntilMs).toLocaleTimeString()}`
                : "只读 · 自动分析本机网络证据"}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          {busy === "toggle" && <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-400" />}
          <Switch label="开启 AI 通道" checked={status.enabled} onChange={(on) => void setEnabled(on)} disabled={busy !== null} />
          <button type="button" aria-label="关闭" onClick={onDone} className="rounded-lg p-1 text-zinc-400 transition hover:bg-hover hover:text-zinc-100">
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <AccessControls status={status} busy={!!busy} grant={grant} undo={undo} />
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-hairline px-5 pb-3.5">
        <SegmentedControl
          label="接入方式"
          size="sm"
          value={tab}
          options={[
            { id: "agents", label: "一键接入" },
            { id: "manual", label: "通用 MCP 配置" },
          ]}
          onChange={setTab}
        />
        {tab === "agents" && (
          <div className="flex items-center gap-1">
            {detectedAgents.length > 0 && detectedAgents.length < allAgents.length && (
              <button
                type="button"
                onClick={() => setShowAllAgents((v) => !v)}
                className="inline-flex h-7 items-center whitespace-nowrap rounded-full px-2.5 text-[12px] text-zinc-400 transition hover:bg-hover hover:text-zinc-100"
              >
                {showAllAgents ? "仅看本机" : `全部 ${allAgents.length} 款`}
              </button>
            )}
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void run("scan", scan)}
              className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[12px] text-zinc-400 transition hover:bg-hover hover:text-zinc-100 disabled:opacity-50"
            >
              <RotateCw className={`h-3 w-3 ${busy === "scan" ? "animate-spin" : ""}`} />
              扫描
            </button>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
        {tab === "agents" ? (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-2.5">
              {visibleAgents.map((a) => (
                <AgentCard key={a.id} agent={a} selected={selected.has(a.id)} disabled={busy !== null} onToggle={() => toggle(a.id)} />
              ))}
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="px-0.5 text-[12px] font-medium text-zinc-400">接入后直接这样说（点击复制）</div>
              {PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => {
                    void copyText(p).then((ok) => {
                      if (!ok) return;
                      setCopiedPrompt(p);
                      window.setTimeout(() => setCopiedPrompt((cur) => (cur === p ? null : cur)), 1400);
                    });
                  }}
                  className="lg-hover-tile flex h-9 items-center justify-between gap-2 rounded-xl px-3.5 text-left text-[12.5px] text-zinc-300 transition hover:text-zinc-100"
                >
                  <span className="truncate">“{p}”</span>
                  {copiedPrompt === p ? (
                    <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3 shrink-0 text-zinc-500 opacity-60" />
                  )}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                label="MCP 配置格式"
                size="sm"
                value={snippetKind}
                options={[
                  { id: "json", label: "标准 JSON" },
                  { id: "opencode", label: "OpenCode" },
                  { id: "toml", label: "TOML" },
                  { id: "cli", label: "CLI 命令" },
                ]}
                onChange={setSnippetKind}
              />
              <button
                type="button"
                onClick={() => void copyUniversal()}
                className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium text-zinc-100"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? "已复制" : "复制配置"}
              </button>
            </div>
            <pre className="overflow-x-auto rounded-2xl border border-hairline bg-well px-4 py-3.5 font-mono-num text-[12px] leading-relaxed text-zinc-200 select-text">
              {snippet}
            </pre>
            <p className="px-0.5 text-[12px] leading-relaxed text-zinc-500">
              适用于 Cherry Studio、Cline、Roo Code、Trae 或任意支持 MCP stdio 的客户端。复制后若通道尚未开启，将自动为您打开。
            </p>
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-hairline px-5 py-3.5">
        <button
          type="button"
          onClick={() => setTab((cur) => (cur === "agents" ? "manual" : "agents"))}
          className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[12px] text-zinc-400 transition hover:bg-hover hover:text-zinc-100"
        >
          <Terminal className="h-3.5 w-3.5" />
          {tab === "agents" ? "其他客户端？查看通用配置" : "返回一键接入"}
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => (changes === 0 ? onDone() : void apply())}
          className="lg-cta inline-flex h-9 min-w-[112px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-4 text-[13px] font-medium disabled:opacity-50"
        >
          {busy === "apply" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {cta}
        </button>
      </div>
    </div>
  );
};

interface AiBridgeModalProps {
  open: boolean;
  onClose: () => void;
  onToast: (msg: string) => void;
  /** 懒加载完成、弹窗已接手时回调，入口据此收起加载状态。 */
  onLoaded?: () => void;
}

export const AiBridgeModal: React.FC<AiBridgeModalProps> = ({ open, onClose, onToast, onLoaded }) => {
  useEffect(() => {
    if (open) onLoaded?.();
  }, [open, onLoaded]);
  return (
    <AnimatedModal open={open} onClose={onClose} aria-label="AI Agent 接入" panelClassName="max-w-[560px] !p-0 !overflow-hidden">
      <AiBridgePanel onToast={onToast} onDone={onClose} />
    </AnimatedModal>
  );
};
