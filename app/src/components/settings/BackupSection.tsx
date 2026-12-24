import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CloudDownload, CloudUpload, Loader2, RefreshCw } from "lucide-react";
import { relaunch } from "@tauri-apps/plugin-process";
import { api, isTauriRuntime } from "../../lib/tauri";
import type { WebDavStatus } from "../../types/engine";
import { FormSection } from "../ui/Controls";
import { Select } from "../ui/Select";
import { AnimatedModal } from "../AnimatedModal";

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("zh-CN", { hour12: false }) : "从未备份");
const sources = [
  { value: "latest", label: "最新加密快照" },
  { value: "previous", label: "上一份加密快照" },
  { value: "legacy", label: "旧版明文备份" },
] as const;
type Source = (typeof sources)[number]["value"];
type Task = "backup" | "restore";
/** 读取状态显式建模：桌面端首次读取失败时保留可重试入口，而不是让表单永久禁用。 */
type LoadState = "loading" | "failed" | "ready" | "preview";

const btn =
  "lg-glass-pill inline-flex h-[var(--control-lg)] items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--radius-control)] px-3 text-[13px] font-medium text-[var(--ink-primary)] disabled:opacity-40";
const cta =
  "lg-cta inline-flex h-[var(--control-lg)] items-center justify-center gap-2 rounded-[var(--radius-control)] px-4 text-[13px] font-medium disabled:opacity-40";
const field = "ui-field h-[var(--control-lg)] w-full text-[13px]";

/** WebDAV 地址按去掉尾部斜杠比较，与后端保存时的写法一致。 */
const trimSlash = (value: string) => value.trim().replace(/\/+$/, "");

interface Account {
  url: string;
  user: string;
  password: string;
}

function isEdited(status: WebDavStatus | null, account: Account): boolean {
  if (!status) return false;
  return trimSlash(account.url) !== trimSlash(status.url) || account.user.trim() !== status.username || account.password.length > 0;
}

const LoadNotice: React.FC<{ state: LoadState; onRetry: () => void }> = ({ state, onRetry }) => {
  if (state === "failed") {
    return (
      <div role="status" className="ui-row flex items-center gap-3 px-4 py-3">
        <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--state-warn)]" />
        <span className="min-w-0 flex-1 text-[13px] text-[var(--ink-secondary)]">读取 WebDAV 设置失败，备份与恢复已暂停。</span>
        <button type="button" onClick={onRetry} className={btn}>
          <RefreshCw className="h-3.5 w-3.5" />
          重试读取
        </button>
      </div>
    );
  }
  if (state === "preview") {
    return (
      <div className="ui-row flex items-center gap-2 px-4 py-3 text-[13px] text-[var(--ink-muted)]">
        <CloudUpload className="h-4 w-4 shrink-0" />
        浏览器预览不提供 WebDAV 备份与恢复，桌面端可用。
      </div>
    );
  }
  return null;
};

interface AccountFormProps {
  account: Account;
  onChange: (patch: Partial<Account>) => void;
  /** 已保存过账号时按钮写「保存修改」。 */
  saved: boolean;
  keepPassword: boolean;
  busy: boolean;
  canSave: boolean;
  onSave: () => void;
}

const AccountForm: React.FC<AccountFormProps> = ({ account, onChange, saved, keepPassword, busy, canSave, onSave }) => (
  <>
    <input
      value={account.url}
      onChange={(e) => onChange({ url: e.target.value })}
      placeholder="WebDAV 目录地址（https://）"
      aria-label="WebDAV 地址"
      className={field}
    />
    <div className="flex flex-wrap items-center gap-2">
      <input
        value={account.user}
        onChange={(e) => onChange({ user: e.target.value })}
        placeholder="账号"
        aria-label="WebDAV 账号"
        className={`${field} min-w-[120px] flex-1`}
      />
      <input
        type="password"
        value={account.password}
        onChange={(e) => onChange({ password: e.target.value })}
        placeholder={keepPassword ? "已保存，可输入新密码" : "请输入 WebDAV 密码"}
        aria-label="WebDAV 密码"
        className={`${field} min-w-[140px] flex-1`}
      />
      <button type="button" disabled={!canSave} onClick={onSave} className={cta}>
        {busy ? "保存中…" : saved ? "保存修改" : "保存"}
      </button>
    </div>
  </>
);

interface BackupDialogProps {
  task: Task | null;
  busy: boolean;
  onClose: () => void;
  /** 成功返回 null，失败返回要显示的原因。 */
  onSubmit: (task: Task, source: Source, phrase: string) => Promise<string | null>;
}

const COPY: Record<Task, { title: string; hint: string; action: string; busy: string }> = {
  backup: {
    title: "加密备份",
    hint: "订阅链接和原文可能包含连接凭据。请另设至少 12 个字符的备份口令，勿与 WebDAV 密码相同。口令不会保存，遗失后无法恢复。",
    action: "加密并上传",
    busy: "正在上传…",
  },
  restore: {
    title: "从云端恢复",
    hint: "将覆盖同 ID 订阅和自定义配置，保留已有节点。恢复成功后应用会重启。",
    action: "恢复并重启",
    busy: "正在恢复…",
  },
};

const BackupDialog: React.FC<BackupDialogProps> = ({ task, busy, onClose, onSubmit }) => {
  // 退场动画期间 task 已清空，继续显示刚才那一项的文案。
  const [shown, setShown] = useState<Task>("backup");
  if (task && task !== shown) setShown(task);
  const [source, setSource] = useState<Source>("latest");
  const [phrase, setPhrase] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState("");

  const copy = COPY[shown];
  const backingUp = shown === "backup";
  const legacy = !backingUp && source === "legacy";
  const mismatch = backingUp && repeat.length > 0 && repeat !== phrase;
  const canSubmit = legacy || (backingUp ? [...phrase.trim()].length >= 12 && repeat === phrase : phrase.length > 0);

  const close = () => {
    onClose();
    setSource("latest");
    setPhrase("");
    setRepeat("");
    setError("");
  };
  const submit = async () => {
    if (!task || !canSubmit || busy) return;
    setError("");
    const failure = await onSubmit(task, source, legacy ? "" : phrase);
    if (failure) setError(failure);
    else close();
  };

  return (
    <AnimatedModal
      open={!!task}
      onClose={() => {
        if (!busy) close();
      }}
      aria-label={copy.title}
      panelClassName="max-w-sm"
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h3 className="text-[15px] font-semibold text-[var(--ink-primary)]">{copy.title}</h3>
        {!backingUp && (
          <Select<Source>
            value={source}
            disabled={busy}
            aria-label="恢复版本"
            options={sources}
            onChange={(next) => {
              setSource(next);
              setPhrase("");
              setError("");
            }}
          />
        )}
        <p className="text-[13px] leading-relaxed text-[var(--ink-secondary)]">
          {copy.hint}
          {legacy && "旧版文件未经加密，请仅恢复自己创建且可信的备份。"}
        </p>
        {!legacy && (
          <input
            className={field}
            type="password"
            autoComplete="off"
            aria-label="备份口令"
            placeholder="备份口令"
            value={phrase}
            disabled={busy}
            onChange={(e) => {
              setPhrase(e.target.value);
              setError("");
            }}
          />
        )}
        {backingUp && (
          <input
            className={field}
            type="password"
            autoComplete="off"
            aria-label="确认口令"
            placeholder="再次输入备份口令"
            value={repeat}
            disabled={busy}
            onChange={(e) => setRepeat(e.target.value)}
          />
        )}
        {(error || mismatch) && (
          <p role="alert" className="text-[13px] text-[var(--state-error)]">
            {error || "两次输入的口令不一致"}
          </p>
        )}
        <div className="mt-1 flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={close} className={btn}>
            取消
          </button>
          <button type="submit" disabled={busy || !canSubmit} className={cta}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {busy ? copy.busy : copy.action}
          </button>
        </div>
      </form>
    </AnimatedModal>
  );
};

const EMPTY: Account = { url: "", user: "", password: "" };
const reason = (e: unknown, fallback: string) => (typeof e === "string" ? e : fallback);

export const BackupSection: React.FC<{ onToast: (msg: string) => void }> = ({ onToast }) => {
  const [loadState, setLoadState] = useState<LoadState>(isTauriRuntime() ? "loading" : "preview");
  const [status, setStatus] = useState<WebDavStatus | null>(null);
  const [account, setAccount] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [task, setTask] = useState<Task | null>(null);

  const sync = useCallback((next: WebDavStatus) => {
    setStatus(next);
    setAccount({ url: next.url, user: next.username, password: "" });
    setLoadState("ready");
  }, []);

  const load = useCallback(() => {
    if (!isTauriRuntime()) return;
    setLoadState("loading");
    void api
      .webdavStatus()
      .then(sync)
      .catch(() => setLoadState("failed"));
  }, [sync]);

  useEffect(load, [load]);

  const edited = isEdited(status, account);
  const configured = Boolean(status?.url && status.passwordSet);
  const ready = loadState === "ready" && configured && !edited && !busy;
  const canSave = loadState === "ready" && Boolean(account.url.trim() && account.user.trim() && account.password) && !busy;
  const note = loadState !== "ready" || busy || ready ? null : configured ? "修改尚未保存，保存后才能备份或恢复" : "先填写并保存 WebDAV 地址、账号和密码";

  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    try {
      sync(await api.webdavSave(account.url.trim(), account.user.trim(), account.password));
      onToast("WebDAV 已保存");
    } catch (e) {
      onToast(reason(e, "保存失败"));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (kind: Task, source: Source, phrase: string): Promise<string | null> => {
    if (!ready) return "WebDAV 设置尚未就绪";
    setBusy(true);
    try {
      if (kind === "backup") {
        sync(await api.webdavBackup(phrase));
        onToast("加密备份已上传并核验");
        setBusy(false);
        return null;
      }
      const r = await api.webdavRestore(source, phrase);
      onToast(`已恢复 ${r.subscriptions} 个订阅，新增 ${r.nodesAdded} 个节点，保留 ${r.nodesSkipped} 个已有节点`);
      // 恢复成功后保持 busy 直到应用重启，避免旧界面继续改动刚恢复的数据。
      window.setTimeout(
        () =>
          void relaunch().catch(() => {
            setBusy(false);
            onToast("已恢复，请手动重启应用");
          }),
        1200,
      );
      return null;
    } catch (e) {
      setBusy(false);
      return reason(e, "操作失败，请检查 WebDAV 设置");
    }
  };

  const lastBackup = when(status?.lastBackupAt ?? null);
  return (
    <FormSection title="备份与同步" footer="订阅原文、自定义配置和节点清单在本机加密后上传。请使用可信的 HTTPS 目录，旧版明文文件需自行清理。">
      <LoadNotice state={loadState} onRetry={load} />
      <fieldset disabled={busy || loadState !== "ready"} className="ui-row m-0 flex min-w-0 flex-col gap-2.5 border-0 px-4 py-3">
        {loadState === "loading" ? (
          <div role="status" className="flex h-[var(--control-lg)] items-center gap-2 text-[13px] text-[var(--ink-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            正在读取 WebDAV 设置…
          </div>
        ) : (
          <AccountForm
            account={account}
            onChange={(patch) => setAccount((prev) => ({ ...prev, ...patch }))}
            saved={configured}
            keepPassword={configured && !edited}
            busy={busy && !task}
            canSave={canSave}
            onSave={() => void save()}
          />
        )}
      </fieldset>
      <div className="ui-row flex min-h-[56px] flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-[13px] text-[var(--ink-primary)]" title={lastBackup}>
            上次备份：{lastBackup}
          </span>
          {note && <span className={`text-[12px] leading-[17px] ${configured ? "text-[var(--state-warn)]" : "text-[var(--ink-muted)]"}`}>{note}</span>}
        </div>
        <button type="button" disabled={!ready} onClick={() => setTask("backup")} className={btn}>
          <CloudUpload className="h-4 w-4" />
          加密备份
        </button>
        <button type="button" disabled={!ready} onClick={() => setTask("restore")} className={btn}>
          <CloudDownload className="h-4 w-4" />
          从云端恢复
        </button>
      </div>
      <BackupDialog task={task} busy={busy} onClose={() => setTask(null)} onSubmit={submit} />
    </FormSection>
  );
};
