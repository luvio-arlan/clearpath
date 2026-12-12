import type { CustomConfig } from "../types/subscription.ts";
import { DEFAULT_CUSTOM_CONFIG } from "./subscription.ts";

export type ConfigPresetId = "clean" | "compat";

export interface ConfigPresetMeta {
  id: ConfigPresetId;
  title: string;
  fits: string;
  badge: string;
}

export const CONFIG_PRESETS: ReadonlyArray<ConfigPresetMeta> = [
  { id: "clean", title: "防泄露", fits: "AI 与日常上网首选，拦截 QUIC", badge: "推荐" },
  { id: "compat", title: "流畅兼容", fits: "视频会议、游戏，放行 QUIC", badge: "低延迟" },
];

export interface ComposeModeMeta {
  id: "merge" | "managed";
  title: string;
  summary: string;
}

export const COMPOSE_MODES: ReadonlyArray<ComposeModeMeta> = [
  { id: "merge", title: "保留订阅分组", summary: "沿用订阅里的流媒体、AI 等分组" },
  { id: "managed", title: "澄径精简分组", summary: "只留节点选择、自动测速、故障转移" },
];

export interface GuardItem {
  label: string;
  on: boolean;
}

export type GuardVerdict = "all" | "quic-open" | "exposed";

export function describeGuards(cfg: CustomConfig): { items: GuardItem[]; verdict: GuardVerdict } {
  const items: GuardItem[] = [
    { label: "IPv6 防泄露", on: !cfg.ipv6 },
    { label: cfg.dnsEnhancedMode === "fake-ip" ? "Fake-IP DNS" : "Redir-Host DNS", on: cfg.dnsEnable },
    { label: "QUIC 拦截", on: cfg.blockQuic },
    { label: "域名嗅探", on: cfg.snifferEnable },
    { label: "TCP 并发", on: cfg.tcpConcurrent },
    { label: `指纹 ${cfg.clientFingerprint}`, on: true },
  ];
  const off = items.filter((g) => !g.on);
  const verdict = off.length === 0 ? "all" : off.length === 1 && !cfg.blockQuic ? "quic-open" : "exposed";
  return { items, verdict };
}

const GUARD_BASELINE = {
  ipv6: false,
  dnsEnable: true,
  dnsEnhancedMode: "fake-ip",
  tcpConcurrent: true,
  snifferEnable: true,
} as const satisfies Partial<CustomConfig>;

export function applyConfigPreset(current: CustomConfig, preset: ConfigPresetId): CustomConfig {
  const base: CustomConfig = { ...current, ...GUARD_BASELINE };
  return { ...base, blockQuic: preset === "clean" };
}

export function detectConfigPreset(cfg: CustomConfig): ConfigPresetId | "custom" {
  const baselineGuard =
    !cfg.ipv6 && cfg.dnsEnable && cfg.dnsEnhancedMode === "fake-ip" && cfg.tcpConcurrent && cfg.snifferEnable;
  if (!baselineGuard) return "custom";
  return cfg.blockQuic ? "clean" : "compat";
}

export function summarizeExpertOverrides(cfg: CustomConfig): string {
  const dns = !cfg.dnsEnable ? "系统 DNS" : cfg.dnsEnhancedMode === "fake-ip" ? "Fake-IP" : "Redir-Host";
  const notes = [`端口 ${cfg.mixedPort}`, dns, `TUN ${cfg.tunStack}`];
  if (cfg.fakeIpFilter.length > 0) notes.push(`Fake-IP 白名单 ${cfg.fakeIpFilter.length}`);
  if (cfg.clientFingerprint !== "chrome") notes.push(`指纹 ${cfg.clientFingerprint}`);
  if (cfg.extraYaml.trim()) notes.push("附加 YAML");
  return notes.join(" · ");
}

/** 一键安心：内核参数回到推荐默认（防泄露全开、AI 友好、国内直连），用户自有内容与接管方式原样保留。 */
const SAFE_LABELS: ReadonlyArray<[ReadonlyArray<keyof CustomConfig>, string]> = [
  [["ipv6"], "IPv6 防泄露"],
  [["dnsEnable", "dnsEnhancedMode", "directDns", "proxyDns"], "DNS 防泄露"],
  [["blockQuic"], "QUIC 拦截"],
  [["snifferEnable"], "域名嗅探"],
  [["cnDirect", "bypassLan", "bypassCaptive"], "国内与局域网直连"],
  [["composeMode"], "订阅分组"],
  [["tcpConcurrent", "keepAliveIdle", "keepAliveInterval", "findProcessMode"], "连接性能"],
  [["clientFingerprint", "tunStack", "tunMtu", "tunStrictRoute"], "TLS 指纹与 TUN"],
  [["extraYaml"], "附加 YAML（将清空）"],
];

export function restoreSafeMode(current: CustomConfig): CustomConfig {
  const { mode, mixedPort, allowLan, systemProxy, tunEnable, fakeIpFilter, customRules, bypass, chains } = current;
  return { ...DEFAULT_CUSTOM_CONFIG, mode, mixedPort, allowLan, systemProxy, tunEnable, fakeIpFilter, customRules, bypass, chains };
}

export function safeModeChanges(current: CustomConfig): string[] {
  const target = restoreSafeMode(current);
  const differs = (k: keyof CustomConfig) => JSON.stringify(current[k]) !== JSON.stringify(target[k]);
  return SAFE_LABELS.filter(([keys]) => keys.some(differs)).map(([, label]) => label);
}
