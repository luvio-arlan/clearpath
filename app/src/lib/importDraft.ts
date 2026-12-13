import type { ImportSubscriptionRequest } from "../types/subscription.ts";

export const SOURCES = [
  { id: "url", label: "订阅链接" },
  { id: "paste", label: "粘贴配置" },
  { id: "file", label: "本地文件" },
] as const;

export type ImportSource = (typeof SOURCES)[number]["id"];
export interface FileContent {
  name: string;
  text: string;
}
export const MAX_FILE_BYTES = 4 * 1024 * 1024;

export function subscriptionRequest(source: ImportSource, name: string, url: string, paste: string, file: FileContent | null): ImportSubscriptionRequest {
  const title = name.trim() || undefined;
  if (source === "url") {
    const link = url.trim();
    try {
      if (!/^https?:\/\//i.test(link) || !new URL(link).hostname) throw new Error();
    } catch {
      throw new Error("请输入完整的 HTTP 或 HTTPS 订阅链接");
    }
    return { name: title, url: link };
  }
  if (source === "file") {
    if (!file) throw new Error("请选择配置文件");
    if (!file.text.trim()) throw new Error("文件没有内容，请重新选择");
    return { name: title || file.name.replace(/\.(ya?ml|json|txt|conf)$/i, ""), rawContent: file.text };
  }
  if (!paste.trim()) throw new Error("请粘贴配置内容或节点分享链接");
  return { name: title, rawContent: paste };
}
