import type { CustomConfig } from "../types/subscription.ts";
import { DEFAULT_CUSTOM_CONFIG } from "./subscription.ts";

export type ConfigPresetId = "clean" | "compat" | "lan";

export interface ConfigPresetMeta {
  id: ConfigPresetId;
  title: string;
  subtitle: string;
  badge: string;
}

export const CONFIG_PRESETS: ReadonlyArray<ConfigPresetMeta> = [
  {
    id: "clean",
    title: "极净防泄露",
    subtitle: "零泄露最优基线，AI 与日常首选",
    badge: "推荐",
  },
  {
    id: "compat",
    title: "极速兼容",
    subtitle: "放行 QUIC，适配音视频与复杂网络",
    badge: "低阻",
  },
  {
    id: "lan",
    title: "局域网共享",
    subtitle: "同网段手机平板共享本机线路",
    badge: "共享",
  },
];

export function applyConfigPreset(current: CustomConfig, preset: ConfigPresetId): CustomConfig {
  const base: CustomConfig = {
    ...DEFAULT_CUSTOM_CONFIG,
    mode: current.mode,
    mixedPort: current.mixedPort,
    composeMode: current.composeMode,
    tunEnable: current.tunEnable,
    systemProxy: current.systemProxy,
    cnDirect: current.cnDirect,
    bypassLan: current.bypassLan,
    bypassCaptive: current.bypassCaptive,
    bypass: current.bypass,
    chains: current.chains,
    customRules: current.customRules,
    extraYaml: current.extraYaml,
  };
  if (preset === "compat") {
    return { ...base, blockQuic: false, allowLan: false };
  }
  if (preset === "lan") {
    return { ...base, allowLan: true };
  }
  return base;
}

export function detectConfigPreset(cfg: CustomConfig): ConfigPresetId | "custom" {
  const baselineGuard =
    !cfg.ipv6 &&
    cfg.dnsEnable &&
    cfg.dnsEnhancedMode === "fake-ip" &&
    cfg.tcpConcurrent &&
    cfg.snifferEnable;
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
