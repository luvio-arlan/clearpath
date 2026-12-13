import type React from "react";
import { useEffect, useState } from "react";
import { CloudDownload, CloudUpload, Loader2 } from "lucide-react";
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
const btn =
  "lg-glass-pill inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-[13px] font-medium text-zinc-100 disabled:opacity-40";
const cta = "lg-cta inline-flex h-9 items-center justify-center gap-2 rounded-xl px-4 text-[13px] font-medium disabled:opacity-40";
const field = "ui-field !h-9 w-full text-[13px]";

export const BackupSection: React.FC<{ onToast: (msg: string) => void }> = ({ onToast }) => {
  const [status, setStatus] = useState<WebDavStatus | null>(null);
  const [url, setUrl] = useState("");
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [task, setTask] = useState<Task | null>(null);
  const [renderedTask, setRenderedTask] = useState<Task>("backup");
  const openTask = (next: Task) => {
    setRenderedTask(next);
    setTask(next);
  };
  const [source, setSource] = useState<Source>("latest");
  const [phrase, setPhrase] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState("");

  const sync = (next: WebDavStatus) => {
    setStatus(next);
    setUrl(next.url);
    setUser(next.username);
    setPassword("");
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在挂载时读取一次 WebDAV 状态
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let alive = true;
    void api
      .webdavStatus()
      .then((next) => {
        if (alive) sync(next);
      })
      .catch(() => {
        if (alive) onToast("读取 WebDAV 设置失败，请重新打开设置");
      });
    return () => {
      alive = false;
    };
  }, [onToast]);

  const sameTarget = Boolean(status && url.trim().replace(/\/+$/, "") === status.url && user.trim() === status.username);
  const keepPassword = status?.passwordSet && sameTarget;
  const ready = keepPassword && !password && !busy;
  const canSave = status && url.trim() && user.trim() && password && !busy;
  const backingUp = renderedTask === "backup";
  const legacy = !backingUp && source === "legacy";
  const mismatch = backingUp && repeat && repeat !== phrase;
  const canSubmit = legacy || (backingUp ? [...phrase.trim()].length >= 12 && repeat === phrase : phrase.length > 0);

  const close = () => {
    setTask(null);
    setSource("latest");
    setPhrase("");
    setRepeat("");
    setError("");
  };

  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    try {
      sync(await api.webdavSave(url.trim(), user.trim(), password));
      onToast("WebDAV 已保存");
    } catch (e) {
      onToast(typeof e === "string" ? e : "保存失败");
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!task || !canSubmit || !ready) return;
    setBusy(true);
    setError("");
    try {
      if (backingUp) {
        sync(await api.webdavBackup(phrase));
        onToast("加密备份已上传并核验");
      } else {
        const r = await api.webdavRestore(source, legacy ? "" : phrase);
        onToast(`已恢复 ${r.subscriptions} 个订阅，新增 ${r.nodesAdded} 个节点，保留 ${r.nodesSkipped} 个已有节点`);
        window.setTimeout(
          () =>
            void relaunch().catch(() => {
              setBusy(false);
              onToast("已恢复，请手动重启应用");
            }),
          1200,
        );
      }
      close();
      if (!backingUp) return;
    } catch (e) {
      setError(typeof e === "string" ? e : "操作失败，请检查 WebDAV 设置");
    }
    setBusy(false);
  };

  return (
    <FormSection title="备份与同步" footer="订阅原文、自定义配置和节点清单在本机加密后上传。请使用可信的 HTTPS 目录，旧版明文文件需自行清理。">
      <fieldset disabled={busy || !status} className="ui-row flex min-w-0 flex-col gap-2 px-3.5 py-3">
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="WebDAV 目录地址" aria-label="WebDAV 地址" className={field} />
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2">
          <input value={user} onChange={(e) => setUser(e.target.value)} placeholder="账号" aria-label="WebDAV 账号" className={field} />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={keepPassword ? "已保存，可输入新密码" : "请输入 WebDAV 密码"}
            aria-label="WebDAV 密码"
            className={field}
          />
          <button type="button" disabled={!canSave} onClick={() => void save()} className={cta}>
            保存
          </button>
        </div>
      </fieldset>
      <div className="ui-row flex h-14 items-center gap-3 px-3.5">
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-zinc-400">上次备份：{when(status?.lastBackupAt ?? null)}</span>
        <button type="button" disabled={!ready} onClick={() => openTask("backup")} className={btn}>
          <CloudUpload className="h-4 w-4" />
          加密备份
        </button>
        <button type="button" disabled={!ready} onClick={() => openTask("restore")} className={btn}>
          <CloudDownload className="h-4 w-4" />
          从云端恢复
        </button>
      </div>
      <AnimatedModal
        open={!!task}
        onClose={() => {
          if (!busy) close();
        }}
        aria-label={backingUp ? "加密备份" : "从云端恢复"}
        panelClassName="max-w-sm"
      >
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <h3 className="text-[15px] font-semibold text-zinc-100">{backingUp ? "加密备份" : "从云端恢复"}</h3>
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
          <p className="text-[13px] leading-relaxed text-zinc-300">
            {backingUp
              ? "订阅链接和原文可能包含连接凭据。请另设至少 12 个字符的备份口令，勿与 WebDAV 密码相同。口令不会保存，遗失后无法恢复。"
              : "将覆盖同 ID 订阅和自定义配置，保留已有节点。恢复成功后应用会重启。"}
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
            <p role="alert" className="text-[13px] text-rose-400">
              {error || "两次输入的口令不一致"}
            </p>
          )}
          <div className="mt-1 flex justify-end gap-2">
            <button type="button" disabled={busy} onClick={close} className={btn}>
              取消
            </button>
            <button type="submit" disabled={busy || !canSubmit} className={cta}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {backingUp ? "加密并上传" : "恢复并重启"}
            </button>
          </div>
        </form>
      </AnimatedModal>
    </FormSection>
  );
};
