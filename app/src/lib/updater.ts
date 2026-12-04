export const PERIODIC_UPDATE_CHECK_MS = 6 * 60 * 60 * 1000;
export const FALLBACK_RELEASES_URL = "https://github.com/luvio-arlan/clearpath/releases/latest";

const DEFAULT_NOTES_SUMMARY = "包含最新功能优化与稳定性修复，支持应用内一键自动更新";

export function formatTagVersion(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  return trimmed.startsWith("v") || trimmed.startsWith("V") ? `v${trimmed.slice(1)}` : `v${trimmed}`;
}

export function nextPreviewVersion(currentVersion: string): string {
  const parts = currentVersion
    .trim()
    .replace(/^[vV]/, "")
    .split(".")
    .map((n) => Number.parseInt(n, 10));
  if (parts.length >= 3 && parts.every((n) => Number.isFinite(n))) {
    return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
  }
  return `${currentVersion.replace(/^[vV]/, "")}-next`;
}

export function summarizeReleaseNotes(raw?: string | null, maxLen = 88): string {
  if (!raw?.trim()) return DEFAULT_NOTES_SUMMARY;
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !line.startsWith("#") &&
        !line.startsWith("---") &&
        !line.startsWith(">"),
    )
    .map((line) =>
      line
        .replace(/^(?:[-*•]|\d+\.)\s+/, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean);

  if (lines.length === 0) return DEFAULT_NOTES_SUMMARY;
  const joined = lines.slice(0, 2).join(" · ");
  if (joined.length <= maxLen) return joined;
  return `${joined.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function formatUpdateError(err: unknown): string {
  const raw = (err instanceof Error ? err.message : String(err ?? "")).trim();
  const lower = raw.toLowerCase();

  if (!raw) {
    return "自动更新未能完成，请重试或手动下载最新版本";
  }
  if (/timeout|timed out|deadline/i.test(lower)) {
    return "连接更新服务器超时，请检查网络或代理后重试";
  }
  if (/signature|pubkey|minisign|verify|checksum|digest/i.test(lower)) {
    return "安装包签名校验未通过，已中止安装以保障安全";
  }
  if (/permission|eacces|denied|read-only|not writable|eperm/i.test(lower)) {
    return "应用目录缺少写入权限，请点击下方手动下载最新版本覆盖安装";
  }
  if (/404|not found|no update|platform|target|manifest|json/i.test(lower)) {
    return "暂未匹配到当前系统的自动更新包，可点击下方手动下载最新版本";
  }
  if (/network|dns|connect|socket|tls|ssl|fetch|http|sending request|send request|request for url|reset|refused|502|503|504/i.test(lower)) {
    return "无法连接 GitHub 更新服务，请检查网络或代理后重试";
  }
  if (/[\u4e00-\u9fff]/.test(raw)) {
    return raw.length > 96 ? `${raw.slice(0, 95)}…` : raw;
  }
  return "自动更新未能完成，请重试或点击下方手动下载最新版本";
}

export function isPeriodicCheckDue(
  lastCheckedAt: number | null,
  nowMs: number,
  intervalMs = PERIODIC_UPDATE_CHECK_MS,
): boolean {
  if (lastCheckedAt === null) return true;
  return nowMs - lastCheckedAt >= intervalMs;
}

export function formatTransferProgress(downloadedBytes: number, totalBytes: number): string | null {
  const mb = 1024 * 1024;
  if (totalBytes > 0) {
    const done = Math.min(downloadedBytes, totalBytes) / mb;
    const total = totalBytes / mb;
    return `${done.toFixed(1)} / ${total.toFixed(1)} MB`;
  }
  if (downloadedBytes > 0) {
    return `已下载 ${(downloadedBytes / mb).toFixed(1)} MB`;
  }
  return null;
}
