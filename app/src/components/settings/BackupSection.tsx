import React, { useEffect, useState } from "react";
import { CloudDownload, CloudUpload, Loader2 } from "lucide-react";
import { relaunch } from "@tauri-apps/plugin-process";
import { api, isTauriRuntime } from "../../lib/tauri";
import type { WebDavStatus } from "../../types/engine";
import { FormSection } from "../ui/Controls";
import { ConfirmModal } from "../AnimatedModal";

const errText = (e: unknown, fallback: string) => (typeof e === "string" ? e : fallback);
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("zh-CN", { hour12: false }) : "从未备份");

/** WebDAV 备份：订阅、自定义配置与 VPS 节点清单；SSH 凭据与 API Key 不上传。 */
export const BackupSection: React.FC<{ onToast: (msg: string) => void }> = ({ onToast }) => {
  const [status, setStatus] = useState<WebDavStatus | null>(null);
  const [url, setUrl] = useState("");
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"save" | "backup" | "restore" | null>(null);
  const [confirmRestore, setConfirmRestore] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void api.webdavStatus().then((s) => {
      setStatus(s);
      setUrl(s.url);
      setUser(s.username);
    }).catch(() => {});
  }, []);

  const dirty = Boolean(status) && (url.trim() !== status?.url || user.trim() !== status?.username || password !== "");
  const ready = Boolean(status?.url && status.username && status.passwordSet) && !dirty;

  const run = async (kind: "save" | "backup" | "restore", task: () => Promise<void>) => {
    setBusy(kind);
    try {
      await task();
    } catch (e) {
      onToast(errText(e, "操作失败"));
    } finally {
      setBusy(null);
    }
  };

  const save = () =>
    run("save", async () => {
      const next = await api.webdavSave(url.trim(), user.trim(), password || null);
      setStatus(next);
      setPassword("");
      onToast("WebDAV 已保存");
    });
  const backup = () =>
    run("backup", async () => {
      setStatus(await api.webdavBackup());
      onToast("已备份到云端");
    });
  const restore = () =>
    run("restore", async () => {
      const r = await api.webdavRestore();
      onToast(`已恢复 ${r.subscriptions} 个订阅、${r.nodesAdded} 个节点，正在重启`);
      window.setTimeout(() => void relaunch(), 900);
    });

  const btn = "lg-glass-pill inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-[13px] font-medium text-zinc-100 disabled:opacity-40";
  const spin = (k: typeof busy, icon: React.ReactNode) => (busy === k ? <Loader2 className="h-4 w-4 animate-spin" /> : icon);

  return (
    <FormSection title="备份与同步" footer="备份订阅、自定义配置与 VPS 节点清单；SSH 密钥、密码与 API Key 不会上传。公网地址需 https。">
      <div className="ui-row flex flex-col gap-2 px-3.5 py-3">
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="WebDAV 地址，如 https://dav.example.com/dav" aria-label="WebDAV 地址" className="ui-field !h-9 w-full font-mono-num text-[13px]" />
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2">
          <input value={user} onChange={(e) => setUser(e.target.value)} placeholder="账号" aria-label="WebDAV 账号" className="ui-field !h-9 min-w-0 text-[13px]" />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={status?.passwordSet ? "密码已保存，留空不变" : "密码 / 应用专用密码"}
            aria-label="WebDAV 密码"
            className="ui-field !h-9 min-w-0 text-[13px]"
          />
          <button type="button" disabled={!dirty || !url.trim() || !user.trim() || busy !== null} onClick={() => void save()} className="lg-cta inline-flex h-9 items-center whitespace-nowrap rounded-xl px-4 text-[13px] font-medium disabled:opacity-40">
            {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" /> : "保存"}
          </button>
        </div>
      </div>
      <div className="ui-row flex h-14 items-center gap-3 px-3.5">
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-zinc-400">上次备份：{when(status?.lastBackupAt ?? null)}</span>
        <button type="button" disabled={!ready || busy !== null} onClick={() => void backup()} className={btn}>
          {spin("backup", <CloudUpload className="h-4 w-4" />)}
          立即备份
        </button>
        <button type="button" disabled={!ready || busy !== null} onClick={() => setConfirmRestore(true)} className={btn}>
          {spin("restore", <CloudDownload className="h-4 w-4" />)}
          从云端恢复
        </button>
      </div>
      <ConfirmModal
        open={confirmRestore}
        title="从云端恢复"
        message="同 ID 订阅与自定义配置会被云端版本覆盖，本机已有的 VPS 节点保留。恢复后应用自动重启。"
        confirmLabel="恢复并重启"
        onConfirm={() => {
          setConfirmRestore(false);
          void restore();
        }}
        onClose={() => setConfirmRestore(false)}
      />
    </FormSection>
  );
};
