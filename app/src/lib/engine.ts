import type { EngineMode, EnginePhase, EngineStatus } from "../types/engine.ts";

export type EngineTone = "idle" | "busy" | "ok" | "warn" | "error";
export type EngineStep = "install" | "start" | "stop";

interface EngineView {
  tone: EngineTone;
  headline: string;
  checked: boolean;
  busy: boolean;
  locked: boolean;
  detail: string;
  hint: string;
  showMode: boolean;
  action: "profiles" | "update" | null;
}

export const ENGINE_MODE_OPTIONS = [
  { id: "rule", label: "规则", title: "按当前配置的规则选择直连或代理" },
  { id: "global", label: "全局", title: "由全局策略组转发" },
  { id: "direct", label: "直连", title: "不通过代理线路" },
] as const satisfies ReadonlyArray<{ id: EngineMode; label: string; title: string }>;

const MODE_LOCKED_PHASES: ReadonlySet<EnginePhase> = new Set(["unsupported", "installing"]);

export const canSwitchMode = (phase: EnginePhase, pending: EngineStep | null): boolean =>
  !MODE_LOCKED_PHASES.has(phase) && pending !== "stop" && pending !== "install";

const ON_PHASES: ReadonlySet<EnginePhase> = new Set(["starting", "running", "recovering"]);

export const isEngineOn = (phase: EnginePhase): boolean => ON_PHASES.has(phase);

export function normalizeMode(mode: string): EngineMode {
  return mode === "global" || mode === "direct" ? mode : "rule";
}

export function formatUptime(startedAtMs: number | null, now: number): string {
  if (!startedAtMs) return "";
  const mins = Math.max(0, Math.floor((now - startedAtMs) / 60_000));
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return mins % 60 ? `${hours} 小时 ${mins % 60} 分` : `${hours} 小时`;
  return `${Math.floor(hours / 24)} 天`;
}

export function engineToggleSteps(phase: EnginePhase, on: boolean, updateAvailable = false): EngineStep[] {
  if (phase === "unsupported" || phase === "installing") return [];
  if (!on) return isEngineOn(phase) || phase === "failed" ? ["stop"] : [];
  if (phase === "notInstalled" || phase === "needsUpdate") return ["install", "start"];
  if (phase === "stopped" || phase === "failed") {
    return updateAvailable ? ["install", "start"] : ["start"];
  }
  return [];
}

export function errorAction(message: string | null | undefined): "profiles" | null {
  return message && /订阅|节点|自定义配置/.test(message) ? "profiles" : null;
}

export function shortError(message: string): string {
  const first = message.split(/\n|：|:\s+/)[0]?.trim() ?? "";
  if (!first) return "启动失败";
  return first.length <= 44 ? first : `${first.slice(0, 43)}…`;
}

export function terminalProxyCommand(mixedPort: number, os: string): string {
  const port = mixedPort > 0 ? mixedPort : 7897;
  if (os === "windows") {
    return `$env:HTTPS_PROXY="http://127.0.0.1:${port}"; $env:HTTP_PROXY="http://127.0.0.1:${port}"; $env:ALL_PROXY="socks5://127.0.0.1:${port}"`;
  }
  return `export https_proxy=http://127.0.0.1:${port} http_proxy=http://127.0.0.1:${port} all_proxy=socks5://127.0.0.1:${port}`;
}

interface DescribeOptions {
  now: number;
  error?: string | null;
  pending?: EngineStep | null;
  verifying?: boolean;
  captureBadge?: boolean;
}

const MODE_COPY: Record<EngineMode, string> = {
  rule: "按规则选择直连或代理",
  global: "全局模式 · 由所选线路转发",
  direct: "直连模式 · 全部流量不经代理",
};

function phaseView(status: EngineStatus, opts: DescribeOptions): EngineView {
  const base: EngineView = {
    tone: "idle",
    headline: "代理未开启",
    checked: false,
    busy: false,
    locked: false,
    detail: "",
    hint: "",
    showMode: false,
    action: null,
  };
  const profile = status.profileName?.trim() || "当前订阅";
  const uptime = formatUptime(status.startedAtMs, opts.now);
  const mode = normalizeMode(status.mode);
  const modeCopy = MODE_COPY[mode];
  let view: EngineView;
  switch (status.phase) {
    case "unsupported":
      view = { ...base, locked: true, headline: "暂不支持", detail: "当前平台暂不支持", hint: "请在搭载 Apple 芯片的 Mac 上使用 TUN 引擎" };
      break;
    case "notInstalled":
      view = { ...base, detail: "首次连接需要系统授权", hint: "将安装澄径网络服务；之后开关不再需要密码" };
      break;
    case "needsUpdate":
      view = { ...base, tone: "warn", detail: "连接时将更新网络服务", hint: "已安装的网络服务与当前版本不兼容" };
      break;
    case "installing":
      view = status.helperVersion
        ? {
            ...base,
            tone: "busy",
            checked: true,
            busy: true,
            locked: true,
            headline: "正在更新服务",
            detail: "同步更新网络服务…",
            hint: "请在系统弹窗中输入密码，完成后自动恢复连接",
          }
        : { ...base, tone: "busy", checked: true, busy: true, locked: true, headline: "等待授权", detail: "等待系统授权…", hint: "请在系统弹窗中完成授权" };
      break;
    case "starting":
      view = { ...base, tone: "busy", checked: true, busy: true, locked: true, headline: "正在连接…", detail: "正在启动内核…", hint: `线路：${profile}` };
      break;
    case "running":
      if (mode === "direct") {
        view = {
          ...base,
          tone: "warn",
          checked: true,
          showMode: true,
          headline: "直连模式",
          detail: "当前流量不经代理",
          hint: `当前已切为全局直连，本机流量直接出站（线路：${profile}）`,
          action: status.updateAvailable ? "update" : null,
        };
      } else if (!status.tunEnabled && !status.systemProxy) {
        view = {
          ...base,
          tone: "warn",
          checked: true,
          showMode: true,
          headline: "仅代理端口",
          detail: `未接管系统流量 · 仅监听 :${status.mixedPort}`,
          hint: `TUN 与系统代理均已关闭，浏览器流量不会经过澄径；请开启「TUN 虚拟网卡」或「系统代理」（线路：${profile}）`,
          action: status.updateAvailable ? "update" : null,
        };
      } else {
        view = {
          ...base,
          tone: "ok",
          checked: true,
          showMode: true,
          headline: "代理已开启",
          detail: opts.verifying
            ? "正在检测网络出口…"
            : status.updateAvailable
              ? "网络服务可同步更新"
              : status.tunEnabled || opts.captureBadge
                ? modeCopy
                : `系统代理 · ${modeCopy}`,
          hint: status.updateAvailable
            ? "新版本包含网络服务更新，点击同步即可一键升级并自动恢复"
            : `订阅：${profile}${uptime ? ` · 已连接 ${uptime}` : ""} · 端口 :${status.mixedPort}`,
          action: status.updateAvailable ? "update" : null,
        };
      }
      break;
    case "recovering":
      view = {
        ...base,
        tone: "warn",
        checked: true,
        busy: true,
        showMode: true,
        headline: "正在自动恢复",
        detail: `内核异常，自动恢复中（第 ${status.restarts} 次）`,
        hint: status.lastError ?? "网络已先恢复为系统默认线路",
      };
      break;
    case "failed":
      view = {
        ...base,
        tone: "error",
        headline: "连接失败",
        detail: shortError(status.lastError || "请检查配置后重试"),
        hint: status.lastError ?? "",
        action: errorAction(status.lastError),
      };
      break;
    default:
      view = {
        ...base,
        detail: status.updateAvailable ? "开启代理时自动同步网络服务" : `开启后${modeCopy}`,
        hint: status.updateAvailable ? "开启代理时将顺带升级网络服务（需授权一次）并立即启动" : `线路：${profile}`,
      };
  }

  return view;
}

export function describeEngine(status: EngineStatus, opts: DescribeOptions): EngineView {
  let view = phaseView(status, opts);
  if (opts.pending === "install" && !view.busy) {
    view = { ...view, tone: "busy", checked: true, busy: true, locked: true, headline: "等待授权", detail: "等待系统授权…" };
  } else if (opts.pending === "start" && !view.busy && status.phase !== "running") {
    view = { ...view, tone: "busy", checked: true, busy: true, locked: true, headline: "正在连接…", detail: "正在启动内核…" };
  } else if (opts.pending === "stop") {
    view = { ...view, tone: "busy", checked: false, busy: true, locked: true, showMode: false, headline: "正在断开…", detail: "正在恢复系统网络…" };
  } else if (opts.error && !opts.pending) {
    view = {
      ...view,
      tone: "error",
      headline: view.checked ? "操作未完成" : "连接失败",
      detail: shortError(opts.error),
      hint: opts.error,
      action: errorAction(opts.error),
    };
  } else if (status.phase === "running" && status.lastError && !opts.pending) {
    view = { ...view, tone: "warn", headline: "请检查系统代理", detail: shortError(status.lastError), hint: status.lastError };
  } else if (status.dnsPending && !opts.pending && (status.phase === "running" || status.phase === "stopped")) {
    const takeover = status.phase === "running" && status.tunEnabled;
    view = {
      ...view,
      tone: "warn",
      headline: takeover ? "DNS 接管待确认" : "DNS 恢复待确认",
      detail: takeover ? "网络服务将自动复查" : "请核对系统网络设置",
      hint: takeover ? "尚未确认所有网络服务的 DNS，下一轮巡检会重试" : "部分 DNS 尚未确认恢复，原设置快照已保留。请在系统设置中核对当前网络的 DNS。",
    };
  } else if (status.phase === "stopped" && status.lastError && !opts.pending) {
    view = { ...view, tone: "warn", detail: shortError(status.lastError), hint: status.lastError };
  }
  return view;
}
