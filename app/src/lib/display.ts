// 订阅里的节点 / 分组名常带 emoji（🇭🇰、🚀、⚡）。后端名称保持原样（store-selected 以名称为键），
// 仅在展示层剥离并换成单色标记与线性图标。

const REGIONAL = /[\u{1F1E6}-\u{1F1FF}]/gu;
// biome-ignore lint/suspicious/noMisleadingCharacterClass: 有意逐个码点剥离 emoji 组件（VS16、ZWJ、肤色修饰），不需要整簇匹配
const PICTO = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{FE0E}\u{200D}\u{20E3}\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]/gu;
const EDGE = /^[\s|·•\-_:：/\\]+|[\s|·•\-_:：/\\]+$/g;

export function flagToCc(flag: string | null | undefined): string | null {
  if (!flag) return null;
  const points = [...flag.matchAll(REGIONAL)].map((m) => (m[0].codePointAt(0) ?? 0) - 0x1f1e6 + 65);
  if (points.length < 2) return null;
  return String.fromCharCode(points[0], points[1]);
}

export function normalizeCc(cc: string | null | undefined): string | null {
  const v = cc?.trim().toUpperCase();
  return v && /^[A-Z]{2}$/.test(v) ? v : null;
}

/** 节点配置仍以国旗字符持久化（后端契约），输入两位地区代码时就地转换。 */
export function ccToFlag(input: string): string {
  const cc = normalizeCc(input);
  if (!cc) return input.trim();
  return String.fromCodePoint(...[...cc].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

export function cleanLabel(name: string | null | undefined): string {
  if (!name) return "";
  const out = name
    .replace(PICTO, " ")
    .replace(/\s{2,}/g, " ")
    .replace(EDGE, "")
    .trim();
  return out || name.trim();
}

/** 自由文本（如内核日志）里夹带的节点名：去掉表情与国旗，不折叠分隔符。 */
export function stripPictos(text: string): string {
  return text
    .replace(PICTO, "")
    .replace(/([[(（])\s+/g, "$1")
    .replace(/ {2,}/g, " ")
    .trim();
}

export type GroupIntent = "select" | "auto" | "fallback" | "balance" | "ai" | "media" | "direct" | "reject" | "other";

const INTENT_RULES: ReadonlyArray<[GroupIntent, RegExp]> = [
  ["direct", /^direct$|直连|全球直连|国内/i],
  ["reject", /^reject$|拦截|广告|屏蔽|净化/i],
  ["auto", /自动|测速|url-?test|auto|最快|最低延迟/i],
  ["fallback", /故障|转移|fallback|备用|容灾/i],
  ["balance", /负载|均衡|load-?balance|轮询/i],
  ["ai", /\bai\b|openai|chatgpt|claude|gemini|copilot|智能体|人工智能/i],
  ["media", /流媒体|奈飞|netflix|youtube|disney|spotify|tiktok|media|视频|音乐/i],
  ["select", /节点选择|选择|proxy|代理|手动|select|全局/i],
];

export function groupIntent(name: string): GroupIntent {
  const label = cleanLabel(name);
  return INTENT_RULES.find(([, re]) => re.test(label))?.[0] ?? "other";
}
