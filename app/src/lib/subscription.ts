import type {
  ComposedConfigResult,
  ConfigValidationIssue,
  CustomConfig,
  ParsedProxyPreview,
  SubscriptionProfile,
  SubscriptionQuotaOverride,
  SubscriptionUserInfo,
  UpdateSubscriptionQuotaRequest,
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
  directDns: ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"],
  proxyDns: ["https://cloudflare-dns.com/dns-query", "https://dns.google/dns-query"],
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
  nowMs: number = Date.now(),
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

/** 配额输入按十进制 GB（1 GB = 10⁹ 字节），与 VPS 面板一致。 */
export const QUOTA_GB = 1e9;
const MAX_QUOTA_GB = 1024 * 1024;

export function parseGbInput(raw: string, label: string, opts?: { allowZero?: boolean }): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(trimmed) || !Number.isFinite(num) || num < 0 || (!opts?.allowZero && num === 0)) {
    throw new Error(`${label}请输入${opts?.allowZero ? "不小于 0 的" : "大于 0 的"}有效数字`);
  }
  if (num > MAX_QUOTA_GB) {
    throw new Error(`${label}超出有效范围`);
  }
  const bytes = Math.round(num * QUOTA_GB);
  if (num > 0 && !bytes) throw new Error(`${label}不能小于 1 字节`);
  return bytes;
}

export function formatGbInput(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "";
  const gb = bytes / QUOTA_GB;
  return Number(gb.toFixed(2)).toString();
}

export function dateInputToExpireTs(dateStr: string): number | null {
  const trimmed = dateStr.trim();
  if (!trimmed) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!m) throw new Error("到期日格式无效");
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d, 23, 59, 59);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) {
    throw new Error("到期日不是有效的日期");
  }
  const ts = Math.floor(dt.getTime() / 1000);
  if (ts <= 0) throw new Error("到期日超出有效范围");
  return ts;
}

export function expireTsToDateInput(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return "";
  const ms = ts > 1e12 ? ts : ts * 1000;
  const dt = new Date(ms);
  if (Number.isNaN(dt.getTime())) return "";
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function isQuotaOverrideEmpty(ov: SubscriptionQuotaOverride | null | undefined): boolean {
  if (!ov) return true;
  return (ov.multiplier ?? 1) <= 1 && ov.totalBytes == null && ov.expire == null && ov.calibratedUsedBytes == null && !ov.autoRatio;
}

export function formatRatio(milli: number): string {
  return `${(milli / 1000).toFixed(2)}×`;
}

/** 列表上的计费口径标签；1× 不标注。 */
export function billingModeTag(ov: SubscriptionQuotaOverride | null | undefined): string | null {
  if (ov?.autoRatio) return ov.learnedRatioMilli != null ? `自动 ${formatRatio(ov.learnedRatioMilli)}` : "自动";
  return ov?.multiplier === 2 ? "双向" : null;
}

const MIN_RATIO_MILLI = 500;
const MAX_RATIO_MILLI = 4000;
const MIN_LEARN_RAW_DELTA = 1e9;

/** 与 Rust learn_ratio_milli 一致：相邻两次校准的「面板增量 ÷ 原始增量」。 */
export function learnRatioMilli(prev: SubscriptionQuotaOverride | null | undefined, rawUsedNow: number, calibratedNow: number): number | null {
  if (prev?.calibratedUsedBytes == null || prev.calibratedRawBaseline == null) return null;
  const rawDelta = rawUsedNow - prev.calibratedRawBaseline;
  const billedDelta = calibratedNow - prev.calibratedUsedBytes;
  if (rawDelta < MIN_LEARN_RAW_DELTA || billedDelta < 0) return null;
  const milli = Math.floor((billedDelta * 1000) / rawDelta);
  return milli >= MIN_RATIO_MILLI && milli <= MAX_RATIO_MILLI ? milli : null;
}

function scaleRaw(ov: SubscriptionQuotaOverride, raw: number): number {
  if (ov.autoRatio && ov.learnedRatioMilli != null) return Math.floor((raw * ov.learnedRatioMilli) / 1000);
  return raw * (ov.multiplier >= 2 ? 2 : 1);
}

export function applyQuotaOverridePreview(
  raw: SubscriptionUserInfo | null | undefined,
  ov: SubscriptionQuotaOverride | null | undefined,
): SubscriptionUserInfo | null {
  if (!ov || isQuotaOverrideEmpty(ov)) return raw ?? null;
  const rawUp = Math.max(0, raw?.upload ?? 0);
  const rawDown = Math.max(0, raw?.download ?? 0);
  const rawUsed = rawUp + rawDown;
  let upload = scaleRaw(ov, rawUp);
  let download = scaleRaw(ov, rawDown);
  if (ov.calibratedUsedBytes != null) {
    const baseline = Math.max(0, ov.calibratedRawBaseline ?? 0);
    if (!(raw && rawUsed < baseline)) {
      upload = 0;
      download = ov.calibratedUsedBytes + scaleRaw(ov, Math.max(0, rawUsed - baseline));
    }
  }
  const total = ov.totalBytes && ov.totalBytes > 0 ? ov.totalBytes : (raw?.total ?? 0);
  const expire = ov.expire && ov.expire > 0 ? ov.expire : (raw?.expire ?? null);
  if (!raw && total === 0 && !expire && ov.calibratedUsedBytes == null) return null;
  return { upload, download, total, expire };
}

export function resolveQuotaOverride(
  prev: SubscriptionQuotaOverride | null | undefined,
  raw: SubscriptionUserInfo | null | undefined,
  req: UpdateSubscriptionQuotaRequest,
): SubscriptionQuotaOverride | null {
  const rawUsed = Math.max(0, raw?.upload ?? 0) + Math.max(0, raw?.download ?? 0);
  const calibratedUsedBytes = req.recalibrate ? req.calibratedUsedBytes : (prev?.calibratedUsedBytes ?? null);
  const calibratedRawBaseline = req.recalibrate ? (req.calibratedUsedBytes != null ? rawUsed : null) : (prev?.calibratedRawBaseline ?? null);
  const autoRatio = Boolean(req.autoRatio);
  const learned = req.recalibrate && autoRatio && req.calibratedUsedBytes != null ? learnRatioMilli(prev, rawUsed, req.calibratedUsedBytes) : null;
  const next: SubscriptionQuotaOverride = {
    multiplier: autoRatio || req.multiplier >= 2 ? 2 : 1,
    totalBytes: req.totalBytes && req.totalBytes > 0 ? req.totalBytes : null,
    expire: req.expire && req.expire > 0 ? req.expire : null,
    calibratedUsedBytes,
    calibratedRawBaseline,
    autoRatio,
    learnedRatioMilli: autoRatio ? (learned ?? prev?.learnedRatioMilli ?? null) : null,
  };
  return isQuotaOverrideEmpty(next) ? null : next;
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

export function filterProxyNodes(nodes: ParsedProxyPreview[], query: string, protocolFilter: string): ParsedProxyPreview[] {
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

export function toggleVisibleNodes(selected: ReadonlySet<number>, nodes: ParsedProxyPreview[]): Set<number> {
  const unimported = nodes.filter((n) => !n.alreadyInFleet);
  const allSelected = unimported.length > 0 && unimported.every((n) => selected.has(n.index));
  const next = new Set(selected);
  for (const node of unimported) {
    if (allSelected) next.delete(node.index);
    else next.add(node.index);
  }
  return next;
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
        upload: 18e9,
        download: 142e9,
        total: 1000e9,
        expire: Math.floor((Date.now() + 45 * 86_400_000) / 1000),
      },
      rawUserInfo: {
        upload: 18e9,
        download: 142e9,
        total: 1000e9,
        expire: Math.floor((Date.now() + 45 * 86_400_000) / 1000),
      },
      quotaOverride: null,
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

export function buildPreviewComposedConfig(cfg: CustomConfig, profile: SubscriptionProfile | null): ComposedConfigResult {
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
    ...nodes.map((n) => `  - { name: ${JSON.stringify(n.name)}, type: ${n.protocol}, server: ${n.server}, port: ${n.port} }`),
    "rules:",
    ...(cfg.cnDirect ? ['  - "PROCESS-PATH-REGEX,(?i)/(WeChat|QQ|企业微信|DingTalk|Feishu)\\\\.app/,DIRECT"'] : []),
    ...(cfg.blockQuic
      ? [
          `  - "${cfg.cnDirect ? "AND,((NETWORK,UDP),(DST-PORT,443),(NOT,((OR,((GEOSITE,CN),(GEOIP,CN,no-resolve)))))),REJECT" : "AND,((NETWORK,UDP),(DST-PORT,443)),REJECT"}"`,
        ]
      : []),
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
