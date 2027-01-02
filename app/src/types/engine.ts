export type EnginePhase = "unsupported" | "notInstalled" | "needsUpdate" | "installing" | "stopped" | "starting" | "running" | "recovering" | "failed";

export type EngineMode = "rule" | "global" | "direct";

export interface EngineStatus {
  phase: EnginePhase;
  mode: EngineMode | string;
  tunEnabled: boolean;
  dnsPending?: boolean;
  tunRequested?: boolean;
  systemProxyRequested?: boolean;
  systemProxy: boolean;
  mixedPort: number;
  composeMode: string;
  helperVersion: string | null;
  updateAvailable: boolean;
  restarts: number;
  lastError: string | null;
  startedAtMs: number | null;
  profileId: string | null;
  profileName: string | null;
}

export interface ProxyNode {
  name: string;
  kind: string;
  delayMs: number | null;
  flag: string;
  region: string;
}

export interface ProxyGroup {
  name: string;
  kind?: string;
  selectable?: boolean;
  now: string | null;
  leaf: string | null;
  nodes: ProxyNode[];
}

export interface ProxyCatalog {
  connected: boolean;
  group: string | null;
  now: string | null;
  leaf: string | null;
  /** 兼容仅提供主组的旧目录。 */
  nodes?: ProxyNode[];
  groups?: ProxyGroup[];
}

export interface ExitIpDetail {
  ip: string;
  flag: string;
  countryCode: string | null;
  regionLabel: string;
  city: string | null;
  asn: string | null;
  org: string | null;
  ipKind: "dual_isp" | "isp" | "datacenter" | "unknown" | string;
  ipKindLabel: string;
  purityScore: number | null;
  purityLevel: "clean" | "watch" | "high" | "unknown" | string;
  isProxy: boolean | null;
  isVpn: boolean | null;
  isTor: boolean | null;
  isAbuser: boolean | null;
  dnsblChecked: number;
  dnsblListed: number;
  riskScore: number | null;
}

export interface ExitAiService {
  key: "chatgpt" | "claude" | "gemini" | string;
  name: string;
  status: "clean" | "challenge" | "blocked" | "unavailable" | string;
  region: string | null;
  exitIp: string | null;
  exitSource: "cloudflare" | "google" | null | string;
  latencyMs: number | null;
  detail: string;
}

interface ExitWebCheck {
  key: "google" | "github" | string;
  name: string;
  ok: boolean;
  region: string | null;
  latencyMs: number | null;
  detail: string;
}

export interface DirectExitInfo {
  ip: string | null;
  location: string;
  isp: string | null;
  latencyMs: number | null;
  isDirect: boolean;
}

export interface ExitProfileSnapshot {
  checkedAt: string;
  checkedAtMs: number;
  mode: EngineMode | string;
  activeProxy: string | null;
  overseas: ExitIpDetail | null;
  aiExit: ExitIpDetail | null;
  aiSameAsOverseas: boolean;
  aiServices: ExitAiService[];
  webChecks: ExitWebCheck[];
  direct: DirectExitInfo | null;
  ipv6Leak: boolean | null;
  ipv6Status?: "clean" | "proxy_ipv6" | "leaked" | string | null;
  exitIpv6?: string | null;
  ipv6Summary?: string | null;
  googleRegion: string | null;
  googleStatus: "ok" | "drifted" | "cn_locked" | "unavailable" | string;
  partial: boolean;
  error: string | null;
}

export interface LiveRule {
  ruleType: string;
  payload: string;
  proxy: string;
}

export interface DeepLinkImport {
  url: string;
  name: string | null;
}

export interface WebDavStatus {
  url: string;
  username: string;
  passwordSet: boolean;
  lastBackupAt: string | null;
}

export interface RestoreSummary {
  subscriptions: number;
  nodesAdded: number;
  nodesSkipped: number;
  createdAt: string;
}

/** 内核对一个域名的真实判定；chains 为 Mihomo 原序（出站节点在前、命中的策略组在后）。 */
export interface RouteTrace {
  host: string;
  outcome: "proxy" | "direct" | "reject" | "closed" | "timeout" | string;
  rule: string;
  rulePayload: string;
  chains: string[];
}

export interface AiAgentInfo {
  id: string;
  name: string;
  detected: boolean;
  installed: boolean;
  configPath: string;
}

export interface AiBridgeStatus {
  writeUntilMs: number | null;
  checkpoint: string | null;
  enabled: boolean;
  listening: boolean;
  command: string;
  args: string[];
  tools: string[];
  agents: AiAgentInfo[];
}
