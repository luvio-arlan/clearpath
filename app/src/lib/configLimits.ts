import type { CustomConfig } from "../types/subscription.ts";

// Kept in sync with subscription/models.rs by the native invariants test.
export const CONFIG_LIMITS = {
  customRules: 200,
  dnsServers: 12,
  extraYamlBytes: 32768,
  bypass: 500,
  fakeIpFilter: 300,
  chains: 32,
  entryDns: 4,
} as const;

export function configLimitError(cfg: CustomConfig): string | null {
  for (const [name, count, limit] of [
    ["自定义规则", cfg.customRules.length, CONFIG_LIMITS.customRules],
    ["国内 DNS", cfg.directDns.length, CONFIG_LIMITS.dnsServers],
    ["代理 DNS", cfg.proxyDns.length, CONFIG_LIMITS.dnsServers],
    ["直连白名单", cfg.bypass.length, CONFIG_LIMITS.bypass],
    ["Fake-IP 白名单", cfg.fakeIpFilter.length, CONFIG_LIMITS.fakeIpFilter],
    ["链式落地", cfg.chains.length, CONFIG_LIMITS.chains],
  ] as const) {
    if (count > limit) return `${name}最多 ${limit} 条，当前 ${count} 条`;
  }
  if (cfg.extraYaml.length * 3 > CONFIG_LIMITS.extraYamlBytes) {
    const bytes = new TextEncoder().encode(cfg.extraYaml).length;
    if (bytes > CONFIG_LIMITS.extraYamlBytes) return `附加 YAML 最多 ${CONFIG_LIMITS.extraYamlBytes} 字节，当前 ${bytes} 字节`;
  }
  if (cfg.bypass.some((e) => e.dns.length > CONFIG_LIMITS.entryDns)) return `每条直连规则最多指定 ${CONFIG_LIMITS.entryDns} 个 DNS`;
  return null;
}
