export interface PaletteCommand {
  id: string;
  title: string;
  /** 补充说明或分组提示，显示在标题右侧。 */
  hint?: string;
  group: string;
  /** 额外检索词：同义词、英文名、字母缩写。 */
  keywords?: string;
}

export interface PaletteAction extends PaletteCommand {
  run: () => void;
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

/** 列表键盘移动：首尾不循环；无结果时返回 -1。 */
export function movePaletteCursor(key: string, current: number, count: number): number | null {
  if (count < 1) return null;
  if (key === "ArrowDown") return current < 0 ? 0 : Math.min(count - 1, current + 1);
  if (key === "ArrowUp") return current < 0 ? count - 1 : Math.max(0, current - 1);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}
