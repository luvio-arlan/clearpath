export const PERIODIC_UPDATE_CHECK_MS = 6 * 60 * 60 * 1000;
export const FALLBACK_RELEASES_URL = "https://github.com/luvio-arlan/clearpath/releases/latest";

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
  const [major, minor, patch] = parts;
  if (major !== undefined && minor !== undefined && patch !== undefined && parts.every((n) => Number.isFinite(n))) {
    return `${major}.${minor}.${patch + 1}`;
  }
  return `${currentVersion.replace(/^[vV]/, "")}-next`;
}

export const CHECK_UNREACHABLE = "暂时连不上更新服务器，请稍后重试";

export function installGuidance(hasNew: boolean, ready: boolean): string {
  return hasNew && !ready ? "自动更新包尚未就绪，请稍后重新检测或前往发布页。" : "安装后应用会自动重启，请先保存修改。";
}

export function formatUpdateError(err: unknown): string {
  const raw = (err instanceof Error ? err.message : String(err ?? "")).trim();
  // 报错常带清单地址（…/latest.json），先去掉 URL 再归类，否则网络错误会被误判为「没有匹配的更新包」
  const lower = raw.replace(/https?:\/\/\S+/gi, "").toLowerCase();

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
  if (/network|dns|connect|socket|tls|ssl|fetch|http|sending request|send request|request for url|reset|refused|502|503|504/i.test(lower)) {
    return "无法连接 GitHub 更新服务，请检查网络或代理后重试";
  }
  if (/404|not found|no update|platform|target|manifest|json/i.test(lower)) {
    return "暂未匹配到当前系统的自动更新包，可点击下方手动下载最新版本";
  }
  if (/[\u4e00-\u9fff]/.test(raw)) {
    return raw.length > 96 ? `${raw.slice(0, 95)}…` : raw;
  }
  return "自动更新未能完成，请重试或点击下方手动下载最新版本";
}

export function isPeriodicCheckDue(lastCheckedAt: number | null, nowMs: number, intervalMs = PERIODIC_UPDATE_CHECK_MS): boolean {
  if (lastCheckedAt === null || nowMs < lastCheckedAt) return true;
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

export type ReleaseNoteTone = "new" | "fix" | "upgrade" | "other";

interface ReleaseNoteItem {
  section: string | null;
  tone: ReleaseNoteTone;
  title: string;
  detail: string | null;
}

export interface ParsedReleaseNotes {
  lead: string | null;
  items: ReleaseNoteItem[];
}

const OPEN_BRACKETS = "（(「『【《“[";
const CLOSE_BRACKETS = "）)」』】》”]";
// 工程类条目对用户价值最低，排到最后、默认折叠。
const LOW_PRIORITY_SECTION = /^(工程|engineering|chore|ci|内部)/i;

function cleanInline(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function sectionTone(section: string | null): ReleaseNoteTone {
  if (!section) return "other";
  if (/新增|新功能|feat|added|new/i.test(section)) return "new";
  if (/修复|fix/i.test(section)) return "fix";
  if (/升级|迁移|upgrade|migrat|breaking/i.test(section)) return "upgrade";
  return "other";
}

/** 在括号外找第一个分隔符，返回其下标；找不到返回 -1。 */
function findTopLevel(text: string, seps: string[], from: number, to: number): number {
  let depth = 0;
  for (let i = 0; i < Math.min(text.length, to); i++) {
    const ch = text.charAt(i);
    if (OPEN_BRACKETS.includes(ch)) depth++;
    else if (CLOSE_BRACKETS.includes(ch)) depth = Math.max(0, depth - 1);
    else if (depth === 0 && i >= from && seps.some((sep) => text.startsWith(sep, i))) return i;
  }
  return -1;
}

function splitTitle(raw: string): { title: string; detail: string | null } {
  const bold = /^\*\*(.+?)\*\*\s*[：:—–-]?\s*/.exec(raw);
  if (bold) {
    const detail = raw
      .slice(bold[0].length)
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .trim();
    return { title: (bold[1] ?? "").trim(), detail: detail || null };
  }
  const text = raw.replace(/\*\*([^*]+)\*\*/g, "$1");
  const finish = (cut: number, skip: number) => {
    const detail = text.slice(cut + skip).trim();
    return { title: text.slice(0, cut).trim(), detail: detail || null };
  };
  const colon = findTopLevel(text, ["：", ": "], 2, 44);
  if (colon > 0) return finish(colon, text[colon] === "：" ? 1 : 2);
  const stop = findTopLevel(text, ["。"], 4, 44);
  if (stop > 0 && stop < text.length - 1) return finish(stop, 1);
  if (text.length <= 44) return { title: text.replace(/[。.]$/, ""), detail: null };
  const comma = findTopLevel(text, ["，", "；"], 6, 36);
  if (comma > 0) return finish(comma, 1);
  return { title: text.replace(/[。.]$/, ""), detail: null };
}

const capture = (re: RegExp, text: string): string | null => re.exec(text)?.[1] ?? null;

/**
 * 把 CHANGELOG / GitHub Release 正文拆成「标题 + 说明」条目，供更新卡片逐条展示。
 * 遇到 `---`（发布页下载区）即停止；引用行、二级标题与链接地址都会被剔除。
 */
export function parseReleaseNotes(raw?: string | null): ParsedReleaseNotes {
  const items: (ReleaseNoteItem & { order: number })[] = [];
  let lead: string | null = null;
  let section: string | null = null;
  let current: string[] | null = null;
  let currentSection: string | null = null;

  const flush = () => {
    if (!current) return;
    const text = cleanInline(current.join(" "));
    current = null;
    if (!text) return;
    const { title, detail } = splitTitle(text);
    items.push({ section: currentSection, tone: sectionTone(currentSection), title, detail, order: items.length });
  };

  for (const line of (raw ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^-{3,}$|^\*{3,}$/.test(trimmed)) break;
    if (!trimmed) {
      flush();
      continue;
    }
    if (trimmed.startsWith(">") || /^#{1,2}\s/.test(trimmed) || trimmed.startsWith("|")) {
      flush();
      continue;
    }
    const heading = capture(/^#{3,6}\s+(.+)$/, trimmed);
    if (heading !== null) {
      flush();
      section = cleanInline(heading.replace(/^[^\p{L}\p{N}]+/u, "")) || null;
      if (section && /^(下载|downloads?)$/i.test(section)) break;
      continue;
    }
    const bullet = capture(/^(?:[-*•+]|\d+[.)])\s+(.*)$/, trimmed);
    if (bullet !== null) {
      flush();
      current = [bullet];
      currentSection = section;
      continue;
    }
    if (current) {
      current.push(trimmed);
    } else if (!lead && !section && items.length === 0) {
      lead = cleanInline(trimmed.replace(/\*\*([^*]+)\*\*/g, "$1")) || null;
    }
  }
  flush();

  const rank = (item: ReleaseNoteItem) => (item.section && LOW_PRIORITY_SECTION.test(item.section) ? 1 : 0);
  items.sort((a, b) => rank(a) - rank(b) || a.order - b.order);
  return { lead, items: items.map(({ order: _order, ...item }) => item) };
}

export function formatByteSize(bytes?: number | null): string | null {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** 下载速度与剩余时间，如「2.4 MB/s · 剩余约 6 秒」；样本不足时返回 null。 */
export function formatTransferRate(bytesPerSec: number, remainingBytes: number): string | null {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return null;
  const mbps = bytesPerSec / (1024 * 1024);
  const speed = mbps >= 1 ? `${mbps.toFixed(1)} MB/s` : `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
  if (!(remainingBytes > 0)) return speed;
  const secs = Math.ceil(remainingBytes / bytesPerSec);
  const eta = secs < 60 ? `${secs} 秒` : `${Math.ceil(secs / 60)} 分钟`;
  return `${speed} · 剩余约 ${eta}`;
}
