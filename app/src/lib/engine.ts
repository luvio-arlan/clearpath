import type { EngineMode, EnginePhase, EngineStatus } from "../types/engine.ts";

export type EngineTone = "idle" | "busy" | "ok" | "warn" | "error";
export type EngineStep = "install" | "start" | "stop";

export interface EngineView {
  tone: EngineTone;
  /** Switch position (optimistic while an operation is in flight). */
  checked: boolean;
  /** An operation is running on its own; the orb animates. */
  busy: boolean;
  /** The switch cannot be operated right now. */
  locked: boolean;
  detail: string;
  hint: string;
  showMode: boolean;
  action: "profiles" | "update" | null;
}

export const ENGINE_MODE_OPTIONS = [
  { id: "rule", label: "规则", title: "按分流规则选择直连或线路" },
  { id: "global", label: "全局", title: "全部流量经当前线路" },
  { id: "direct", label: "直连", title: "全部直连，不经过任何线路" },
] as const satisfies ReadonlyArray<{ id: EngineMode; label: string; title: string }>;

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

/** What a switch flip has to do from the current phase, in order. */
export function engineToggleSteps(
  phase: EnginePhase,
  on: boolean,
  updateAvailable = false
): EngineStep[] {
  if (phase === "unsupported" || phase === "installing") return [];
  if (!on) return isEngineOn(phase) || phase === "failed" ? ["stop"] : [];
  if (phase === "notInstalled" || phase === "needsUpdate") return ["install", "start"];
  if (phase === "stopped" || phase === "failed") {
    return updateAvailable ? ["install", "start"] : ["start"];
  }
  return [];
}

/** Errors the user fixes elsewhere get a direct way there instead of a dead end. */
export function errorAction(message: string | null | undefined): "profiles" | null {
  return message && /订阅|节点|自定义配置/.test(message) ? "profiles" : null;
}

export function shortError(message: string): string {
  const first = message.split(/[\n：:]/)[0]?.trim() ?? "";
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
  /** Local error from the last user action (cleared on the next action). */
  error?: string | null;
  /** A user-initiated operation is pending and its target state is known. */
  pending?: EngineStep | null;
  verifying?: boolean;
}

export function describeEngine(status: EngineStatus, opts: DescribeOptions): EngineView {
  const base: EngineView = {
    tone: "idle",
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
  const channel =
    status.tunEnabled && status.systemProxy
      ? "TUN+代理"
      : !status.tunEnabled && status.systemProxy
        ? `系统代理 :${status.mixedPort}`
        : uptime && uptime !== "刚刚"
          ? `已接管 ${uptime}`
          : "已接管";
  let view: EngineView;
  switch (status.phase) {
    case "unsupported":
      view = { ...base, locked: true, detail: "当前平台暂不支持", hint: "TUN 引擎目前支持 macOS 与 Windows" };
      break;
    case "notInstalled":
      view = { ...base, detail: "首次开启需授权一次", hint: "将安装澄径网络服务；之后开关内核不再需要密码" };
      break;
    case "needsUpdate":
      view = { ...base, tone: "warn", detail: "网络服务需更新 · 打开即一键更新", hint: "已安装的网络服务与当前版本不兼容" };
      break;
    case "installing":
      view = { ...base, tone: "busy", checked: true, busy: true, locked: true, detail: "等待系统授权…", hint: "请在系统弹窗中完成授权" };
      break;
    case "starting":
      view = { ...base, tone: "busy", checked: true, busy: true, locked: true, detail: "正在启动内核…", hint: `线路：${profile}` };
      break;
    case "running":
      if (mode === "direct") {
        view = {
          ...base,
          tone: "warn",
          checked: true,
          showMode: true,
          detail: "直连模式 · 全部流量不经代理",
          hint: `当前已切为全局直连，本机流量直接出站（线路：${profile}）`,
          action: status.updateAvailable ? "update" : null,
        };
      } else {
        view = {
          ...base,
          tone: "ok",
          checked: true,
          showMode: true,
          detail: opts.verifying
            ? "已接管 · 正在验真出口…"
            : status.updateAvailable
              ? "已接管 · 服务可同步更新"
              : `${channel} · ${profile}`,
          hint: status.updateAvailable
            ? `新版本包含网络服务更新（当前 v${status.helperVersion ?? "?"}），点击同步即可一键升级并自动恢复`
            : `线路：${profile} · 端口 :${status.mixedPort}`,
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
        detail: `内核异常，自动恢复中（第 ${status.restarts} 次）`,
        hint: status.lastError ?? "网络已先恢复为系统默认线路",
      };
      break;
    case "failed":
      view = {
        ...base,
        tone: "error",
        detail: `${shortError(status.lastError ?? "")} · 点开关重试`,
        hint: status.lastError ?? "",
        action: errorAction(status.lastError),
      };
      break;
    default:
      view = {
        ...base,
        detail: status.updateAvailable
          ? "有新版服务 · 打开开关自动同步"
          : "未接管 · 流量走系统默认线路",
        hint: status.updateAvailable
          ? "开启接管时将顺带升级网络服务（需授权一次）并立即启动"
          : `线路：${profile}`,
      };
  }

  if (opts.pending === "install" && !view.busy) {
    view = { ...view, tone: "busy", checked: true, busy: true, locked: true, detail: "等待系统授权…" };
  } else if (opts.pending === "start" && !view.busy && status.phase !== "running") {
    view = { ...view, tone: "busy", checked: true, busy: true, locked: true, detail: "正在启动内核…" };
  } else if (opts.pending === "stop") {
    view = { ...view, tone: "busy", checked: false, busy: true, locked: true, showMode: false, detail: "正在恢复系统网络…" };
  } else if (opts.error && !opts.pending) {
    view = { ...view, tone: "error", detail: shortError(opts.error), hint: opts.error, action: errorAction(opts.error) };
  }
  return view;
}
