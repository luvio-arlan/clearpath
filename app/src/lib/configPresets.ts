import type { CustomConfig } from "../types/subscription.ts";

export type ConfigPresetId = "clean" | "compat" | "lan";

export interface ConfigPresetMeta {
  id: ConfigPresetId;
  title: string;
  fits: string;
  badge: string;
  effects: string[];
}

export const CONFIG_PRESETS: ReadonlyArray<ConfigPresetMeta> = [
  {
    id: "clean",
    title: "防泄露",
    fits: "AI 与日常上网首选",
    badge: "推荐",
    effects: ["拦截 QUIC，全部走加密 TCP", "禁用 IPv6，真实 IP 不外泄", "Fake-IP DNS，域名不经本地解析"],
  },
  {
    id: "compat",
    title: "流畅兼容",
    fits: "视频会议、游戏、YouTube",
    badge: "低延迟",
    effects: ["放行 QUIC (UDP 443)，减少卡顿", "IPv6 与 DNS 防泄露保持开启", "个别网站可能绕开分流规则"],
  },
  {
    id: "lan",
    title: "局域网共享",
    fits: "手机、平板借用本机线路",
    badge: "共享",
    effects: ["同 Wi-Fi 设备可连本机端口", "手机 Wi-Fi 代理填「本机 IP:端口」", "其余保护与防泄露一致"],
  },
];

export interface ComposeModeMeta {
  id: "merge" | "managed";
  title: string;
  summary: string;
  fits: string;
}

export const COMPOSE_MODES: ReadonlyArray<ComposeModeMeta> = [
  {
    id: "merge",
    title: "保留订阅分组",
    summary: "沿用订阅自带的分组与规则（如流媒体、AI 专线），澄径只补充防泄露与你的规则",
    fits: "订阅分组用得顺手时",
  },
  {
    id: "managed",
    title: "澄径精简分组",
    summary: "只留「节点选择 / 自动测速 / 故障转移」，规则由澄径统一管理，切线路最简单",
    fits: "订阅分组太多看不懂时",
  },
];

const GUARD_BASELINE = {
  ipv6: false,
  dnsEnable: true,
  dnsEnhancedMode: "fake-ip",
  tcpConcurrent: true,
  snifferEnable: true,
} as const satisfies Partial<CustomConfig>;

export function applyConfigPreset(current: CustomConfig, preset: ConfigPresetId): CustomConfig {
  const base: CustomConfig = { ...current, ...GUARD_BASELINE };
  if (preset === "compat") return { ...base, blockQuic: false, allowLan: false };
  if (preset === "lan") return { ...base, blockQuic: true, allowLan: true };
  return { ...base, blockQuic: true, allowLan: false };
}

export function detectConfigPreset(cfg: CustomConfig): ConfigPresetId | "custom" {
  const baselineGuard =
    !cfg.ipv6 && cfg.dnsEnable && cfg.dnsEnhancedMode === "fake-ip" && cfg.tcpConcurrent && cfg.snifferEnable;
  if (!baselineGuard) return "custom";
  if (cfg.allowLan && cfg.blockQuic) return "lan";
  if (!cfg.allowLan && !cfg.blockQuic) return "compat";
  if (!cfg.allowLan && cfg.blockQuic) return "clean";
  return "custom";
}

export function summarizeExpertOverrides(cfg: CustomConfig): string {
  const notes: string[] = [`端口 :${cfg.mixedPort}`];
  const ruleCount = cfg.customRules.filter((l) => l.trim() && !l.trim().startsWith("#")).length;
  if (ruleCount > 0) notes.push(`${ruleCount} 条规则`);
  if (cfg.extraYaml.trim()) notes.push("附加 YAML");
  if (cfg.clientFingerprint !== "chrome") notes.push(`指纹 ${cfg.clientFingerprint}`);
  if (cfg.tunStack !== "mixed") notes.push(`TUN ${cfg.tunStack}`);
  return notes.join(" · ");
}
