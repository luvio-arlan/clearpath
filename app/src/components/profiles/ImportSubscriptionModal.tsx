import type React from "react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Upload, X } from "lucide-react";
import { MAX_FILE_BYTES, SOURCES, subscriptionRequest, type FileContent, type ImportSource } from "../../lib/importDraft";
import { requestGate } from "../../lib/requestGate";
import type { ImportSubscriptionRequest } from "../../types/subscription";
import { AnimatedModal } from "../AnimatedModal";
import { SegmentedControl } from "../ui/Controls";
import { IconButton } from "../ui/Primitives";

interface ImportSubscriptionModalProps {
  open: boolean;
  prefill?: { url: string; name: string | null } | null;
  onClose: () => void;
  onImport: (req: ImportSubscriptionRequest) => Promise<void>;
}

export const ImportSubscriptionModal: React.FC<ImportSubscriptionModalProps> = ({ open, prefill, onClose, onImport }) => {
  const errorId = useId();
  const [tab, setTab] = useState<ImportSource>("url");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [paste, setPaste] = useState("");
  const [file, setFile] = useState<FileContent | null>(null);
  const [reading, setReading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const validation = { "aria-invalid": Boolean(error), "aria-describedby": error ? errorId : undefined };

  useLayoutEffect(() => {
    if (error && !submitting) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [error, submitting]);
  const reader = useRef(requestGate());
  const fileInput = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    const gate = reader.current;
    setTab("url");
    setUrl(open ? (prefill?.url ?? "") : "");
    setName(open ? (prefill?.name ?? "") : "");
    setPaste("");
    setFile(null);
    setReading(false);
    setError(null);
    return gate.invalidate;
  }, [open, prefill]);

  const selectSource = (next: ImportSource) => {
    if (submitting || next === tab) return;
    reader.current.invalidate();
    setReading(false);
    setTab(next);
    setError(null);
  };
  const close = () => {
    if (!sending.current) onClose();
  };
  const readFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0];
    event.target.value = "";
    if (!selected) return;
    reader.current.invalidate();
    setFile(null);
    setReading(false);
    if (selected.size > MAX_FILE_BYTES) {
      setError("文件超过 4 MiB，请选择更小的文件");
      return;
    }
    const ticket = reader.current.start();
    if (!ticket) return;
    setReading(true);
    setError(null);
    try {
      const text = await selected.text();
      if (ticket.current()) setFile({ name: selected.name, text });
    } catch {
      if (ticket.current()) setError("无法读取文件，请重新选择");
    } finally {
      if (ticket.current()) setReading(false);
      ticket.finish();
    }
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending.current || reading) return;
    sending.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await onImport(subscriptionRequest(tab, name, url, paste, file));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      sending.current = false;
      setSubmitting(false);
    }
  };

  return (
    <AnimatedModal open={open} onClose={close} aria-label="导入订阅" panelClassName="max-w-xl">
      <form ref={form} onSubmit={submit} className="flex flex-col gap-4">
        <header className="flex items-center gap-2">
          <h2 className="flex-1 text-[17px] font-semibold">导入订阅</h2>
          <IconButton label="关闭" disabled={submitting} onClick={close} icon={<X size={16} />} />
        </header>
        <fieldset disabled={submitting} className="flex min-w-0 flex-col gap-4 text-[13px] text-zinc-300">
          <SegmentedControl label="导入方式" value={tab} options={SOURCES} onChange={selectSource} />
          {tab === "url" && (
            <label className="flex flex-col gap-2">
              订阅链接
              <input
                className="ui-field h-10 w-full"
                data-initial-focus=""
                {...validation}
                autoComplete="off"
                spellCheck={false}
                placeholder="https://"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setError(null);
                }}
              />
            </label>
          )}
          {tab === "paste" && (
            <label className="flex flex-col gap-2">
              配置内容或节点分享链接
              <textarea
                {...validation}
                rows={6}
                className="ui-field w-full resize-none font-mono-num"
                spellCheck={false}
                placeholder="Clash / Mihomo、Sing-box、V2Ray、Surge"
                value={paste}
                onChange={(e) => {
                  setPaste(e.target.value);
                  setError(null);
                }}
              />
            </label>
          )}
          {tab === "file" && (
            <>
              <input ref={fileInput} type="file" accept=".yaml,.yml,.json,.txt,.conf" onChange={readFile} className="hidden" />
              <button
                type="button"
                {...validation}
                onClick={() => fileInput.current?.click()}
                className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-hairline bg-well p-5 hover:bg-hover"
              >
                <Upload className="h-5 w-5 text-emerald-400" />
                <span className="max-w-full truncate font-medium">{reading ? "正在读取…" : file?.name || "选择配置文件"}</span>
                <span className="text-[12px] text-zinc-500">YAML、JSON、CONF 或 TXT，最大 4 MiB</span>
              </button>
            </>
          )}
          <label className="flex flex-col gap-2">
            名称（可选）
            <input
              className="ui-field h-10 w-full"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={tab === "file" ? "默认使用文件名" : "留空自动识别"}
            />
          </label>
        </fieldset>
        {error && (
          <div id={errorId} role="alert" className="max-h-[80px] overflow-y-auto break-all text-[12px] text-rose-300">
            {error}
          </div>
        )}
        <footer className="flex justify-end gap-2">
          <button type="button" onClick={close} disabled={submitting} className="lg-glass-pill h-10 rounded-xl px-5 text-[13px]">
            取消
          </button>
          <button type="submit" disabled={submitting || reading} className="lg-cta h-10 rounded-xl px-5 text-[13px] font-medium disabled:opacity-50">
            {submitting ? "正在导入…" : "导入"}
          </button>
        </footer>
      </form>
    </AnimatedModal>
  );
};
