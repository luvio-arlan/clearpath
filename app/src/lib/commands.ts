import { HOST_ONLY, type NavKey } from "./workspace.ts";

export interface PaletteCommand {
  id: string;
  title: string;
  /** 补充说明或分组提示，显示在标题右侧。 */
  hint?: string;
  group: string;
  shortcut?: string;
  /** 额外检索词：同义词、英文名、字母缩写。 */
  keywords?: string;
}

export interface PaletteAction extends PaletteCommand {
  run: () => void;
}

const PAGE_TERMS: Record<NavKey, string> = {
  proxy: "首页 开启 断开 切换线路 网速 延迟 流量 出口 dashboard home latency",
  profiles: "导入 更新 订阅链接 校准 用量 subscription import quota",
  rules: "分流 匹配 路由 routing trace",
  activity: "实时连接 进程 应用 日志 connections logs",
  config: "DNS 覆写 白名单 端口 链式代理 TUN fake-ip mihomo",
  compose: "导出 YAML",
  shield: "防泄露 防泄漏 DNS IPv6 QUIC leak",
  wifi: "wifi 无线网络 信号 抖动 PMTU",
  overview: "主机 负载 监控 server",
  users: "链接 二维码 客户端 分享 share",
  network: "三网 回程 稳定性 测速 speed",
  ipcare: "信誉 地区 黑名单 DNSBL",
  audit: "体检 防火墙 内核参数 SSH",
  settings: "偏好设置 主题 音效 快捷键 网络服务 备份 恢复 WebDAV MCP preferences backup",
};

export function pageCommand(id: NavKey, title: string, visible: readonly NavKey[]) {
  const index = visible.indexOf(id);
  const group = id === "settings" ? "通用" : HOST_ONLY.has(id) ? "VPS 管理" : "订阅管理";
  const shortcut = id === "settings" ? "⌘," : index >= 0 && index < 9 ? `⌘${index + 1}` : undefined;
  return { id, title, group, shortcut, keywords: `${id} ${group} ${PAGE_TERMS[id]}` };
}

const NEEDLE_SPLIT = /\s+/;

function scoreOne(cmd: PaletteCommand, token: string): number {
  const title = cmd.title.toLowerCase();
  if (title === token) return 4;
  if (title.startsWith(token)) return 3;
  if (title.includes(token)) return 2;
  const extra = `${cmd.hint ?? ""} ${cmd.keywords ?? ""}`.toLowerCase();
  if (extra.includes(token)) return 1;
  return 0;
}

/**
 * 按空白分词，每个词都必须命中标题、提示或关键词；
 * 标题前缀优先，其次标题包含，最后按关键词命中。空查询按原顺序返回全部。
 */
export function rankCommands<T extends PaletteCommand>(commands: readonly T[], query: string): T[] {
  const tokens = query.trim().toLowerCase().split(NEEDLE_SPLIT).filter(Boolean);
  if (tokens.length === 0) return [...commands];
  const scored: Array<{ cmd: T; score: number; index: number }> = [];
  commands.forEach((cmd, index) => {
    let total = 0;
    for (const token of tokens) {
      const s = scoreOne(cmd, token);
      if (s === 0) return;
      total += s;
    }
    // 前缀命中标题的排在仅关键词命中之前，输入首个字就能直达页面。
    if (tokens.length === 1 && cmd.title.toLowerCase().startsWith(tokens[0] ?? "")) total += 20;
    scored.push({ cmd, score: total, index });
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((entry) => entry.cmd);
}

/** 列表键盘移动：首尾不循环；无结果时不移动。 */
export function movePaletteCursor(key: string, current: number, count: number): number | null {
  if (count < 1) return null;
  if (key === "ArrowDown") return current < 0 ? 0 : Math.min(count - 1, current + 1);
  if (key === "ArrowUp") return current < 0 ? count - 1 : Math.max(0, current - 1);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}
