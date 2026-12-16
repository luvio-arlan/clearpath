import type { ConnectionsSnapshot, KernelLogBatch, KernelLogEntry, KernelLogLevel, LiveConnection } from "../types/activity";

const SEEDS: Array<[string, string, string, string, string[], string, number]> = [
  ["api.openai.com", "443", "DomainSuffix", "openai.com", ["🇺🇸 圣何塞 02 | 原生", "🤖 AI 专线"], "Cursor", 220_000],
  ["claude.ai", "443", "DomainSuffix", "claude.ai", ["🇺🇸 圣何塞 02 | 原生", "🤖 AI 专线"], "Claude", 90_000],
  ["www.youtube.com", "443", "GeoSite", "youtube", ["🇭🇰 香港 01 | IPLC", "🎬 流媒体"], "Safari", 1_800_000],
  ["rr3---sn-a5mekn7s.googlevideo.com", "443", "GeoSite", "youtube", ["🇭🇰 香港 01 | IPLC", "🎬 流媒体"], "Safari", 1_400_000],
  ["github.com", "443", "Match", "", ["🇯🇵 东京 03 | IPLC", "⚡ 自动测速", "🚀 节点选择"], "git-remote-https", 45_000],
  ["www.baidu.com", "443", "GeoSite", "cn", ["DIRECT"], "Google Chrome", 12_000],
  ["dns.weixin.qq.com", "443", "GeoSite", "cn", ["DIRECT", "🎯 全球直连"], "WeChat", 7_000],
  ["mesu.apple.com", "443", "DomainSuffix", "apple.com", ["DIRECT"], "softwareupdated", 3_000],
  ["ad.doubleclick.net", "443", "GeoSite", "category-ads-all", ["REJECT"], "Google Chrome", 0],
  ["149.154.167.51", "443", "IPCIDR", "149.154.160.0/20", ["🇸🇬 新加坡 01", "🚀 节点选择"], "Telegram", 8_000],
];

const BOOT = Date.now();
const closed = new Set<string>();
let closedAllAt = 0;

export function previewConnections(now: number): ConnectionsSnapshot {
  const elapsed = (now - BOOT) / 1000;
  const connections: LiveConnection[] = SEEDS.map(([host, port, rule, rulePayload, chains, process, rate], i) => {
    const age = 4_000 + i * 37_000 + (i % 3) * 600_000;
    const t = age / 1000 + elapsed;
    const grown = rate * (t - 1.35 * Math.cos(t / 3 + i));
    return {
      id: `preview-${i}`,
      host,
      port,
      network: i === 9 ? "udp" : "tcp",
      inbound: "Tun",
      process,
      rule,
      rulePayload,
      chains,
      download: Math.max(0, Math.round(grown)),
      upload: Math.max(0, Math.round(grown * 0.06)),
      startMs: Math.max(BOOT - age, closedAllAt),
    };
  }).filter((c) => !closed.has(c.id) && (closedAllAt === 0 || now - closedAllAt > 3_000));
  const sum = (k: "download" | "upload") => connections.reduce((s, c) => s + c[k], 0);
  return { uploadTotal: sum("upload"), downloadTotal: sum("download"), connections };
}

export function previewCloseConnection(id: string) {
  closed.add(id);
}

export function previewCloseAll() {
  closed.clear();
  closedAllAt = Date.now();
}

const LINES: Array<[KernelLogLevel, string]> = [
  ["info", "[TCP] 127.x.x.x:52114(Cursor) --> api.openai.com:443 match DomainSuffix(openai.com) using 🤖 AI 专线[🇺🇸 圣何塞 02 | 原生]"],
  ["info", "[TCP] 127.x.x.x:52118(Safari) --> www.youtube.com:443 match GeoSite(youtube) using 🎬 流媒体[🇭🇰 香港 01 | IPLC]"],
  ["debug", "[DNS] www.youtube.com --> [198.x.x.x] A from fakeip-pool"],
  ["info", "[TCP] 127.x.x.x:52121(WeChat) --> dns.weixin.qq.com:443 match GeoSite(cn) using DIRECT"],
  ["warning", "[TCP] dial 🚀 节点选择 (match Match/) 127.x.x.x:52130(git-remote-https) --> github.com:443 error: i/o timeout"],
  ["debug", "[Sniffer] Sniff TCP [198.x.x.x:443]-->[rr3---sn-a5mekn7s.googlevideo.com] success"],
  ["error", '[Provider] 主订阅 pull error: Get "https://sub.example.com/•••": context deadline exceeded'],
  ["info", "[UDP] 127.x.x.x:61022(Telegram) --> 149.x.x.x:443 match IPCIDR(149.154.160.0/20) using 🚀 节点选择[🇸🇬 新加坡 01]"],
];

export function previewKernelLogs(after: number, level: KernelLogLevel, now: number): KernelLogBatch {
  const rank: Record<KernelLogLevel, number> = { debug: 0, info: 1, warning: 2, error: 3 };
  const head = 40 + Math.floor((now - BOOT) / 1500);
  const entries: KernelLogEntry[] = [];
  for (let seq = Math.max(after + 1, head - 300); seq <= head; seq++) {
    const line = LINES[seq % LINES.length];
    if (!line) continue;
    const [lv, message] = line;
    if (rank[lv] >= rank[level]) entries.push({ seq, ts: now - (head - seq) * 1500, level: lv, message });
  }
  return { connected: true, entries };
}
