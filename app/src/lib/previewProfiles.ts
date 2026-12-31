import type { ProxyCatalog, ProxyNode } from "../types/engine.ts";
import type { ParsedProxyPreview, SubscriptionProfile, SubscriptionLive } from "../types/subscription.ts";

// The offline catalog, subscription and menu bar describe a single source.
const id = "preview-clash-1";
const profileName = "示例 Clash 订阅";
const updatedAt = Date.now();
const usage = { upload: 9.6e9, download: 118.4e9, total: 400e9, expire: Math.floor(updatedAt / 1000) + 86_400 * 23 };

const line = (name: string, flag: string, region: string, delayMs: number | null, kind = "Vless"): ProxyNode => ({
  name,
  kind: region ? kind : "group",
  delayMs,
  flag,
  region,
});

const autoGroup = line("⚡ 自动测速", "🌐", "", null);
const tokyo = line("🇯🇵 东京 03 | IPLC", "🇯🇵", "日本", 68, "Trojan");
const singapore = line("🇸🇬 新加坡 01", "🇸🇬", "新加坡", 136, "Hysteria2");
const losAngeles = line("🇺🇸 洛杉矶 01", "🇺🇸", "美国", 172);
const sanJose = line("🇺🇸 圣何塞 02 | 原生", "🇺🇸", "美国", 189);
const PREVIEW_LINES: ProxyNode[] = [
  autoGroup,
  line("♻️ 故障转移", "🌐", "", null),
  line("🇭🇰 香港 01 | IPLC", "🇭🇰", "香港", 48),
  line("🇭🇰 香港 02", "🇭🇰", "香港", 61),
  line("🇭🇰 香港 03 | 家宽", "🇭🇰", "香港", 0),
  line("🇯🇵 东京 01", "🇯🇵", "日本", 92),
  tokyo,
  line("🇯🇵 大阪 02", "🇯🇵", "日本", 286),
  singapore,
  line("🇸🇬 新加坡 02 | 原生", "🇸🇬", "新加坡", 151),
  losAngeles,
  sanJose,
  line("🇺🇸 纽约 01", "🇺🇸", "美国", 236),
  line("🇹🇼 台北 01", "🇹🇼", "台湾", 83),
  line("🇬🇧 伦敦 01", "🇬🇧", "英国", 268),
  line("🇩🇪 法兰克福 01", "🇩🇪", "德国", 422),
];

const first = [losAngeles, tokyo, singapore];
const nodes = [...first, ...PREVIEW_LINES.filter((row) => row.region && !first.includes(row))];

function previewNode(row: ProxyNode, index: number): ParsedProxyPreview {
  return {
    index,
    name: row.name,
    protocol: row.kind.toLowerCase(),
    server: index === 0 ? "203.0.113.88" : index === 1 ? "198.51.100.24" : `192.0.2.${64 + index}`,
    port: index === 1 ? 8443 : 443,
    flag: row.flag,
    city: index === 1 ? "Tokyo" : row.region,
    ispTag: row.kind,
    alreadyInFleet: index === 0,
  };
}

export function buildPreviewSubscriptions(): SubscriptionProfile[] {
  return [
    {
      id,
      name: profileName,
      sourceType: "url",
      hasUrl: true,
      urlPreview: "https://sub.example.com/•••",
      format: "clash",
      nodeCount: nodes.length,
      ruleCount: 42,
      groupCount: 3,
      userInfo: { ...usage },
      rawUserInfo: { ...usage },
      quotaOverride: null,
      updatedAt: new Date(updatedAt).toISOString(),
      lastError: null,
      nodes: nodes.map(previewNode),
    },
  ];
}

export function previewSubscriptionLive(connected: boolean): SubscriptionLive {
  return {
    profileId: id,
    delayMs: connected ? tokyo.delayMs : null,
    profileName,
    nodeCount: nodes.length,
    userInfo: { ...usage },
    mihomoConnected: connected,
    selected: connected ? autoGroup.name : null,
    proxyName: connected ? tokyo.name : null,
    proxyFlag: connected ? tokyo.flag : "🌐",
  };
}

export function buildPreviewCatalog(): ProxyCatalog {
  const mainNodes = PREVIEW_LINES.map((n) => ({ ...n }));
  const aiNodes: ProxyNode[] = [{ ...losAngeles }, { ...sanJose }, { ...tokyo }, { name: "DIRECT", kind: "direct", delayMs: null, flag: "🌐", region: "" }];
  return {
    connected: true,
    group: "🚀 节点选择",
    now: autoGroup.name,
    leaf: tokyo.name,
    nodes: mainNodes,
    groups: [
      { name: "🚀 节点选择", now: autoGroup.name, leaf: tokyo.name, nodes: mainNodes },
      { name: "🤖 AI 专线", now: sanJose.name, leaf: sanJose.name, nodes: aiNodes },
      { name: "🎬 流媒体", now: "🇭🇰 香港 01 | IPLC", leaf: "🇭🇰 香港 01 | IPLC", nodes: mainNodes.slice(2, 8) },
    ],
  };
}
