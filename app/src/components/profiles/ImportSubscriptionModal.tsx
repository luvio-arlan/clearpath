import React, { useCallback, useLayoutEffect, useRef, useState } from "react";
import { FileText, Link2, Upload, X } from "lucide-react";
import type { ImportSubscriptionRequest } from "../../types/subscription";
import { AnimatedModal } from "../AnimatedModal";

interface ImportSubscriptionModalProps {
  open: boolean;
  /** 来自 clash:// 一键导入链接，只预填，仍需用户点导入。 */
  prefill?: { url: string; name: string | null } | null;
  onClose: () => void;
  onImport: (req: ImportSubscriptionRequest) => Promise<void>;
}

type ImportTab = "url" | "paste" | "file";

export const ImportSubscriptionModal: React.FC<ImportSubscriptionModalProps> = ({
  open,
  prefill,
  onClose,
  onImport,
}) => {
  const [tab, setTab] = useState<ImportTab>("url");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [rawContent, setRawContent] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const reset = useCallback(() => {
    setName("");
    setUrl("");
    setRawContent("");
    setFileName(null);
    setError(null);
    setSubmitting(false);
    submittingRef.current = false;
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      reset();
    } else {
      setTab("url");
      setError(null);
      if (prefill) {
        setUrl(prefill.url);
        setName(prefill.name ?? "");
      }
    }
  }, [open, reset, prefill]);

  const handleClose = () => {
    reset();
    onClose();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      setError("配置文件超过 4 MiB 上限");
      return;
    }
    try {
      const text = await file.text();
      setRawContent(text);
      setFileName(file.name);
      if (!name.trim()) {
        setName(file.name.replace(/\.(ya?ml|json|txt|conf)$/i, ""));
      }
      setError(null);
    } catch {
      setError("读取本地文件失败，请重试");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    if (tab === "url" && !url.trim()) {
      setError("请输入订阅链接（http:// 或 https://）");
      return;
    }
    if ((tab === "paste" || tab === "file") && !rawContent.trim()) {
      setError(tab === "file" ? "请先选择一个本地配置文件" : "请粘贴配置内容或节点分享链接");
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await onImport({
        name: name.trim() || undefined,
        url: tab === "url" ? url.trim() : undefined,
        rawContent: tab === "url" ? undefined : rawContent,
      });
      handleClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <AnimatedModal
      open={open}
      onClose={handleClose}
      aria-label="导入主流订阅或本地配置"
      panelClassName="max-w-xl"
    >
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h2 className="text-[16px] font-semibold text-zinc-100">导入订阅与配置</h2>
          <p className="mt-0.5 text-[11.5px] text-zinc-400">
            自由导入 Clash / Mihomo YAML、Sing-box JSON、V2Ray / URI 订阅或 Surge 配置
          </p>
        </div>
        <button
          type="button"
          onClick={handleClose}
          aria-label="关闭"
          className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-hover hover:text-zinc-100"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mb-4 grid grid-cols-3 gap-1.5 rounded-xl bg-well p-1">
        {(
          [
            { id: "url", label: "订阅链接", icon: Link2 },
            { id: "paste", label: "粘贴配置", icon: FileText },
            { id: "file", label: "本地文件", icon: Upload },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setTab(item.id);
                setError(null);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-[12px] font-medium transition ${
                active ? "bg-thumb text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      <form onSubmit={handleSubmit} className="space-y-3.5">
        <label className="block">
          <span className="mb-1 block text-[11.5px] text-zinc-400">配置名称（可选，留空自动识别）</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如 我的 Clash 主订阅 / 自建节点组"
            className="w-full rounded-lg border border-hairline bg-well px-3 py-2 text-[12px] text-zinc-100 outline-none focus:border-emerald-500/50"
          />
        </label>

        {tab === "url" && (
          <label className="block">
            <span className="mb-1 block text-[11.5px] text-zinc-400">订阅链接 URL *</span>
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/api/v1/client/subscribe?token=..."
              className="w-full rounded-lg border border-hairline bg-well px-3 py-2 font-mono-num text-[12px] text-zinc-100 outline-none focus:border-emerald-500/50"
            />
            <span className="mt-1 block text-[11px] text-zinc-500">
              自动以 Clash/Mihomo 兼容头拉取并解析流量/到期信息，仅保存于本机 0600 私有目录。
            </span>
          </label>
        )}

        {tab === "paste" && (
          <label className="block">
            <span className="mb-1 block text-[11.5px] text-zinc-400">配置内容 / 节点分享链接 *</span>
            <textarea
              rows={8}
              value={rawContent}
              onChange={(e) => setRawContent(e.target.value)}
              placeholder={"支持直接粘贴：\n• Clash / Mihomo YAML（含 proxies: 字段）\n• Sing-box JSON（含 outbounds: 字段）\n• Surge .conf（含 [Proxy] 段落）\n• vless:// / vmess:// / trojan:// / ss:// / hysteria2:// / tuic:// 或 Base64 文本"}
              className="w-full rounded-xl border border-hairline bg-well p-3 font-mono-num text-[11.5px] text-zinc-200 outline-none focus:border-emerald-500/50"
            />
          </label>
        )}

        {tab === "file" && (
          <div className="space-y-2.5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".yaml,.yml,.json,.txt,.conf"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-hairline bg-well px-4 py-7 text-center transition hover:border-emerald-500/40 hover:bg-hover"
            >
              <Upload className="h-5 w-5 text-emerald-400" />
              <div className="text-[13px] font-medium text-zinc-100">
                {fileName ? `已选择：${fileName}` : "点击选择本地配置文件"}
              </div>
              <div className="text-[11.5px] text-zinc-400">
                支持 .yaml / .yml / .json / .conf / .txt（最大 4 MiB）
              </div>
            </button>
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-300">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={handleClose}
            className="rounded-lg border border-hairline px-4 py-2 text-[12px] text-zinc-300 transition hover:bg-hover"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="lg-cta rounded-lg px-4 py-2 text-[12px] font-medium transition disabled:opacity-50"
          >
            {submitting ? "解析导入中..." : "解析并导入"}
          </button>
        </div>
      </form>
    </AnimatedModal>
  );
};
