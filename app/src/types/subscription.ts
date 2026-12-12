import type { NodeConfig } from "./telemetry";

export type SubscriptionFormat = "clash" | "singbox" | "uri" | "surge" | string;

export interface SubscriptionUserInfo {
  upload: number;
  download: number;
  total: number;
  expire?: number | null;
}

export interface SubscriptionQuotaOverride {
  multiplier: 1 | 2;
  totalBytes?: number | null;
  expire?: number | null;
  calibratedUsedBytes?: number | null;
  calibratedRawBaseline?: number | null;
}

export interface SubscriptionLive {
  profileId: string;
  profileName: string;
  nodeCount: number;
  userInfo: SubscriptionUserInfo | null;
  mihomoConnected: boolean;
  selected: string | null;
  proxyName: string | null;
  proxyFlag: string;
  delayMs?: number | null;
}

export interface ParsedProxyPreview {
  index: number;
  name: string;
  protocol: string;
  server: string;
  port: number;
  flag: string;
  city: string;
  ispTag: string;
  alreadyInFleet: boolean;
}

export interface SubscriptionProfile {
  id: string;
  name: string;
  sourceType: "url" | "manual" | string;
  hasUrl: boolean;
  urlPreview?: string | null;
  format: SubscriptionFormat;
  nodeCount: number;
  ruleCount: number;
  groupCount: number;
  userInfo?: SubscriptionUserInfo | null;
  rawUserInfo?: SubscriptionUserInfo | null;
  quotaOverride?: SubscriptionQuotaOverride | null;
  updatedAt: string;
  updateIntervalHours?: number | null;
  lastError?: string | null;
  nodes: ParsedProxyPreview[];
}

export interface CustomConfig {
  mode: "rule" | "global" | "direct" | string;
  mixedPort: number;
  allowLan: boolean;
  ipv6: boolean;
  tcpConcurrent: boolean;
  keepAliveIdle: number;
  keepAliveInterval: number;
  clientFingerprint: "chrome" | "firefox" | "safari" | "ios" | "random" | string;
  tunEnable: boolean;
  tunStack: "mixed" | "system" | "gvisor" | string;
  tunMtu: number;
  tunStrictRoute: boolean;
  snifferEnable: boolean;
  dnsEnable: boolean;
  dnsEnhancedMode: "fake-ip" | "redir-host" | string;
  blockQuic: boolean;
  cnDirect: boolean;
  directDns: string[];
  proxyDns: string[];
  fakeIpFilter: string[];
  customRules: string[];
  extraYaml: string;
  bypassLan: boolean;
  bypassCaptive: boolean;
  bypass: BypassEntry[];
  chains: ProxyChain[];
  systemProxy: boolean;
  composeMode: "merge" | "managed" | string;
  findProcessMode: "strict" | "off" | string;
}

export type BypassKind = "domain" | "suffix" | "keyword" | "cidr";

export interface BypassEntry {
  kind: BypassKind | string;
  value: string;
  dns: string[];
  enabled: boolean;
  note: string;
}

export interface ProxyChain {
  relay: string;
  landing: string;
  enabled: boolean;
}

export interface ConfigValidationIssue {
  severity: "error" | "warn" | string;
  code: string;
  line?: number | null;
  message: string;
}

export interface ComposedConfigResult {
  yaml: string;
  proxyCount: number;
  ruleCount: number;
  issues: ConfigValidationIssue[];
  savedPath?: string | null;
}

export interface ImportSubscriptionRequest {
  name?: string;
  url?: string;
  rawContent?: string;
  profileId?: string;
}

export interface UpdateSubscriptionQuotaRequest {
  profileId: string;
  multiplier: 1 | 2;
  totalBytes: number | null;
  expire: number | null;
  calibratedUsedBytes: number | null;
  recalibrate: boolean;
}

export interface BatchImportNodesRequest {
  profileId: string;
  nodeIndices: number[];
}

export interface BatchImportNodesResult {
  imported: number;
  updated: number;
  skipped: number;
  nodes: NodeConfig[];
}

export interface ExportClashConfigRequest {
  profileId?: string | null;
  config?: CustomConfig;
  applyToMihomo?: boolean;
}

export interface MihomoApplyResult {
  ok: boolean;
  savedPath: string;
  reloadedMihomo: boolean;
  message: string;
}
