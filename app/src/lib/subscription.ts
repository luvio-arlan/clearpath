import type {
  ComposedConfigResult,
  ConfigValidationIssue,
  CustomConfig,
  ParsedProxyPreview,
  SubscriptionProfile,
  SubscriptionUserInfo,
} from "../types/subscription.ts";

export const DEFAULT_CUSTOM_CONFIG: CustomConfig = {
  mode: "rule",
  mixedPort: 7897,
  allowLan: false,
  ipv6: false,
  tcpConcurrent: true,
  keepAliveIdle: 15,
  keepAliveInterval: 15,
  clientFingerprint: "chrome",
  tunEnable: true,
  tunStack: "mixed",
  tunMtu: 0,
  tunStrictRoute: true,
  snifferEnable: true,
  dnsEnable: true,
  dnsEnhancedMode: "fake-ip",
  blockQuic: true,
  cnDirect: true,
  directDns: [
    "https://223.5.5.5/dns-query",
    "https://1.12.12.12/dns-query",
  ],
  proxyDns: [
    "https://cloudflare-dns.com/dns-query",
    "https://dns.google/dns-query",
  ],
  fakeIpFilter: [],
  customRules: [],
  extraYaml: "",
  bypassLan: true,
  bypassCaptive: true,
  bypass: [],
  chains: [],
  systemProxy: false,
  composeMode: "merge",
  findProcessMode: "strict",
};

export function formatSubscriptionFormat(fmt: string): string {
  switch (fmt.toLowerCase()) {
    case "clash":
      return "Clash / Mihomo";
    case "singbox":
      return "Sing-box JSON";
    case "uri":
      return "V2Ray / URI";
    case "surge":
      return "Surge";
    default:
      return fmt.toUpperCase() || "自定义";
  }
}

export function formatAutoRefresh(profile: Pick<SubscriptionProfile, "hasUrl" | "updateIntervalHours">): string | null {
  if (!profile.hasUrl) return null;
  const h = profile.updateIntervalHours && profile.updateIntervalHours > 0 ? profile.updateIntervalHours : 24;
  return h % 24 === 0 ? `每 ${h / 24} 天自动更新` : `每 ${h} 小时自动更新`;
}

export function summarizeUserInfo(
  info?: SubscriptionUserInfo | null,
  nowMs: number = Date.now()
): { usedBytes: number; totalBytes: number; pct: number; expireLabel: string | null } | null {
  if (!info) return null;
  const usedBytes = Math.max(0, info.upload) + Math.max(0, info.download);
  const totalBytes = Math.max(0, info.total);
  const pct = totalBytes > 0 ? Math.min(100, (usedBytes / totalBytes) * 100) : 0;
  let expireLabel: string | null = null;
  if (info.expire && info.expire > 0) {
    const expireMs = info.expire > 1e12 ? info.expire : info.expire * 1000;
    const diffDays = Math.ceil((expireMs - nowMs) / 86_400_000);
    if (diffDays <= 0) {
      expireLabel = "已到期";
    } else if (diffDays <= 3650) {
      expireLabel = `剩余 ${diffDays} 天`;
    } else {
      expireLabel = "长期有效";
    }
  }
  return { usedBytes, totalBytes, pct, expireLabel };
}

export function fixGeoipNoResolve(rules: string[]): { rules: string[]; fixedCount: number } {
  let fixedCount = 0;
  const next = rules.map((raw) => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) return raw;
    const upper = trimmed.toUpperCase();
    if (upper.startsWith("GEOIP,") && !upper.endsWith(",NO-RESOLVE")) {
      fixedCount += 1;
      return `${trimmed},no-resolve`;
    }
    return raw;
  });
  return { rules: next, fixedCount };
}

export function filterProxyNodes(
  nodes: ParsedProxyPreview[],
  query: string,
  protocolFilter: string
): ParsedProxyPreview[] {
  const q = query.trim().toLowerCase();
  const proto = protocolFilter.trim().toLowerCase();
  return nodes.filter((node) => {
    if (proto && proto !== "all" && node.protocol.toLowerCase() !== proto) {
      return false;
    }
    if (!q) return true;
    return (
      node.name.toLowerCase().includes(q) ||
      node.city.toLowerCase().includes(q) ||
      node.server.toLowerCase().includes(q) ||
      node.ispTag.toLowerCase().includes(q)
    );
  });
}

export function parseMultilineText(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function buildPreviewSubscriptions(): SubscriptionProfile[] {
  const now = new Date().toISOString();
  return [
    {
      id: "preview-clash-1",
      name: "示例 Clash 订阅",
      sourceType: "url",
      hasUrl: true,
      urlPreview: "https://sub.example.com/•••",
      format: "clash",
      nodeCount: 3,
      ruleCount: 42,
      groupCount: 3,
      userInfo: {
        upload: 18 * 1024 ** 3,
        download: 142 * 1024 ** 3,
        total: 1000 * 1024 ** 3,
        expire: Math.floor((Date.now() + 45 * 86_400_000) / 1000),
      },
      updatedAt: now,
      lastError: null,
      nodes: [
        {
          index: 0,
          name: "🇺🇸 Los Angeles 01",
          protocol: "vless",
          server: "203.0.113.88",
          port: 443,
          flag: "🇺🇸",
          city: "Los Angeles 01",
          ispTag: "VLESS",
          alreadyInFleet: true,
        },
        {
          index: 1,
          name: "🇯🇵 Tokyo 02",
          protocol: "trojan",
          server: "198.51.100.24",
          port: 8443,
          flag: "🇯🇵",
          city: "Tokyo 02",
          ispTag: "Trojan",
          alreadyInFleet: false,
        },
        {
          index: 2,
          name: "🇸🇬 Singapore 03",
          protocol: "hysteria2",
          server: "192.0.2.66",
          port: 443,
          flag: "🇸🇬",
          city: "Singapore 03",
          ispTag: "Hysteria2",
          alreadyInFleet: false,
        },
      ],
    },
  ];
}

export function buildPreviewComposedConfig(
  cfg: CustomConfig,
  profile: SubscriptionProfile | null
): ComposedConfigResult {
  const issues: ConfigValidationIssue[] = [];
  if (cfg.dnsEnable && cfg.dnsEnhancedMode === "fake-ip") {
    cfg.customRules.forEach((rule, idx) => {
      const upper = rule.trim().toUpperCase();
      if (upper.startsWith("GEOIP,") && !upper.endsWith(",NO-RESOLVE")) {
        issues.push({
          severity: "error",
          code: "GEOIP_NO_RESOLVE",
          line: idx + 1,
          message: `第 ${idx + 1} 行 GEOIP 规则在 Fake-IP 模式下缺少 ,no-resolve`,
        });
      }
    });
  }
  const nodes = profile?.nodes ?? [];
  const lines = [
    "# Preview YAML (browser mode)",
    `mixed-port: ${cfg.mixedPort}`,
    `allow-lan: ${cfg.allowLan}`,
    `mode: ${cfg.mode}`,
    `ipv6: ${cfg.ipv6}`,
    `tcp-concurrent: ${cfg.tcpConcurrent}`,
    `tun: { enable: ${cfg.tunEnable}, stack: ${cfg.tunStack} }`,
    `dns: { enable: ${cfg.dnsEnable}, enhanced-mode: ${cfg.dnsEnhancedMode}, fake-ip-filter: ${cfg.fakeIpFilter.length} }`,
    `# proxies: ${nodes.length} nodes`,
    ...nodes.map(
      (n) =>
        `  - { name: ${JSON.stringify(n.name)}, type: ${n.protocol}, server: ${n.server}, port: ${n.port} }`
    ),
    "rules:",
    ...(cfg.cnDirect ? ['  - "PROCESS-PATH-REGEX,(?i)/(WeChat|QQ|企业微信|DingTalk|Feishu)\\\\.app/,DIRECT"'] : []),
    ...(cfg.blockQuic ? [`  - "${cfg.cnDirect ? "AND,((NETWORK,UDP),(DST-PORT,443),(NOT,((OR,((GEOSITE,CN),(GEOIP,CN,no-resolve)))))),REJECT" : "AND,((NETWORK,UDP),(DST-PORT,443)),REJECT"}"`] : []),
    ...cfg.customRules.map((r) => `  - ${JSON.stringify(r)}`),
    '  - "DOMAIN-SUFFIX,openai.com,🤖 AI 专线"',
    '  - "DOMAIN-SUFFIX,chatgpt.com,🤖 AI 专线"',
    '  - "DOMAIN-SUFFIX,anthropic.com,🤖 AI 专线"',
    '  - "DOMAIN-SUFFIX,claude.ai,🤖 AI 专线"',
    '  - "GEOSITE,netflix,🎬 流媒体"',
    '  - "GEOSITE,category-ads-all,REJECT"',
    '  - "GEOSITE,cn,DIRECT"',
    ...(cfg.cnDirect ? ['  - "GEOIP,CN,DIRECT,no-resolve"'] : []),
    '  - "MATCH,🚀 节点选择"',
  ];
  return {
    yaml: lines.join("\n"),
    proxyCount: nodes.length,
    ruleCount: (cfg.blockQuic ? 1 : 0) + cfg.customRules.length + (cfg.cnDirect ? 2 : 0) + 8,
    issues,
    savedPath: null,
  };
}
