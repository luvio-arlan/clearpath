/** 订阅的实时用量随遥测快照下发，定义在这里，避免 telemetry ↔ subscription 循环引用。 */
export interface SubscriptionUserInfo {
  upload: number;
  download: number;
  total: number;
  expire?: number | null;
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

export const DEMO_NODE_ID = "demo-la";

export interface NodeConfig {
  id: string;
  name: string;
  flag: string;
  city: string;
  ispTag: string;
  host: string;
  vlessPort: number;
  panelUrl: string;
  panelConfigured?: boolean;
  hasSubscription?: boolean;
  panelUsername?: string | null;
  subUrl?: string | null;
  mihomoSubUrl?: string | null;
  sshPort: number;
  sshUser: string;
  sshKeyPath?: string | null;
  realityTarget?: string | null;
  monthlyTotalGb: number;
  resetDay: number;
  createdAt: string;
  source: string;
}

export interface HandoffPayload {
  name?: string;
  flag?: string;
  city?: string;
  ispTag?: string;
  host: string;
  vlessPort?: number;
  panelUrl: string;
  panelUsername?: string;
  panelPassword?: string;
  apiToken?: string;
  subUrl?: string;
  mihomoSubUrl?: string;
  sshPort?: number;
  sshUser?: string;
  sshKeyPath?: string;
  realityTarget?: string;
  monthlyTotalGb?: number;
  resetDay?: number;
  source?: string;
}

export interface XuiStatus {
  connected: boolean;
  error?: string | null;
  cpuPercent: number;
  memUsed: number;
  memTotal: number;
  swapUsed: number;
  swapTotal: number;
  diskUsed: number;
  diskTotal: number;
  uptimeSecs: number;
  loads: [number, number, number];
  xrayState: string;
  xrayVersion: string;
  netUpBps: number;
  netDownBps: number;
  netSentTotal: number;
  netRecvTotal: number;
  tcpCount: number;
  udpCount: number;
  panelTransport?: PanelTransport | "";
  hostMonthlyBytes?: number | null;
}

export type PanelTransport = "ssh-tunnel" | "tls" | "plaintext" | "paused" | "none";

export interface ClientQuota {
  email: string;
  enable: boolean;
  upBytes: number;
  downBytes: number;
  totalBytes: number;
  resetDay: number;
  online: boolean;
  linkChecks?: {
    inbounds: number;
    disabled: number;
    unmatched: number;
    missing: number;
    invalid: number;
    distinct: number;
    baseValid: boolean;
    stale: boolean;
  };
  subId?: string | null;
  subUrl?: string | null;
}

export type NodeState = "online" | "degraded" | "offline";
export type IncidentKind = "offline" | "degraded";
export type IncidentStatus = "ongoing" | "resolved" | "interrupted_by_exit" | "interrupted_by_sleep";
export type StabilityRange = "24h" | "7d" | "30d" | "all";

export interface TelemetryPoint {
  ts: number;
  rttMs?: number | null;
  rttMethod?: RttMethod | null;
  nodeState?: NodeState | null;
  vpsDownBps: number;
  vpsUpBps: number;
  xuiConnected?: boolean | null;
  localDownBps: number;
  localUpBps: number;
}

/** `cockpit://live-traffic`：Mihomo `/traffic` 的 1Hz 本机实时速率。 */
export interface LiveTrafficEvent {
  ts: number;
  downBps: number;
  upBps: number;
}

export interface HistoryBucket {
  ts: number;
  avgRttMs?: number | null;
  p95RttMs?: number | null;
  rttMethod?: RttMethod | null;
  state?: NodeState | null;
  onlineSamples?: number;
  degradedSamples?: number;
  offlineSamples?: number;
  lossPct: number;
  avgLocalDownBps: number;
  avgVpsDownBps?: number | null;
  xuiConnected?: boolean | null;
  samples: number;
}

export interface AiProbeResult {
  name: string;
  host: string;
  ok: boolean;
  statusCode?: number | null;
  latencyMs?: number | null;
  coldLatencyMs?: number | null;
  error?: string | null;
}

export interface LocalShieldStatus {
  mihomoConnected: boolean;
  mihomoSource: string;
  mode: string;
  localUpBps: number;
  localDownBps: number;
  localUpTotal: number;
  localDownTotal: number;
  activeConnections: number;
  proxyConnections: number;
  directConnections: number;
  ipv6Disabled?: boolean | null;
  tunEnabled?: boolean | null;
  tunStack?: string | null;
  fakeIpEnabled?: boolean | null;
  quicBlocked?: boolean | null;
  tcpConcurrent?: boolean | null;
  exitIpv4?: string | null;
  ipv6Leak?: boolean | null;
  ipv6Status?: "clean" | "proxy_ipv6" | "leaked" | string | null;
  exitIpv6?: string | null;
  ipv6Summary?: string | null;
  matchesVpsIp?: boolean | null;
  dnsLeak?: boolean | null;
  dnsSummary?: string | null;
}

export interface AuditItem {
  key: string;
  label: string;
  passed: boolean | null;
  actual: string;
  expected: string;
  severity: "critical" | "warn" | "info" | string;
}

export interface AuditReport {
  nodeId: string;
  checkedAt: string;
  score: number;
  fail2banBannedTotal?: number | null;
  fail2banBannedCurrent?: number | null;
  items: AuditItem[];
  error?: string | null;
}

export interface AuditStatusEvent {
  running: boolean;
  autoTriggered: boolean;
  nodeId?: string | null;
}

export type RttMethod = "uplink-tcp" | "tcp" | "http-head" | "ssh-banner";

export interface TelemetrySnapshot {
  nodeId: string;
  timestamp: number;
  healthScore: number;
  healthStatus: "optimal" | "degraded" | "critical" | "demo" | string;
  nodeState?: NodeState;
  rttMs?: number | null;
  rttMethod?: RttMethod;
  jitterMs: number;
  packetLossPct: number;
  xui: XuiStatus;
  clients: ClientQuota[];
  localShield: LocalShieldStatus;
  history: TelemetryPoint[];
  subscription?: SubscriptionLive;
}

export type ProxySnapshot = Pick<TelemetrySnapshot, "nodeId" | "timestamp" | "localShield" | "subscription">;

export interface PlatformInfo {
  os: "macos" | "windows" | "linux" | string;
  arch: string;
  framelessWindow: boolean;
  supportsTrayTitle: boolean;
}

export interface AppSettings {
  trayDisplay: "speed-rtt" | "rtt-only" | "dot-only" | string;
  pollActiveSecs: number;
  pollIdleSecs: number;
  demoMode: boolean;
  autoCheckUpdates: boolean;
  ipCareDailyCheck?: boolean;
  launchAtLogin: boolean;
  inboxDir: string;
  theme: "titanium" | "obsidian" | string;
  glassTransparency?: number;
  engineProfileId?: string | null;
  engineStopOnQuit?: boolean;
  globalShortcuts?: boolean;
}

export type AppSettingsPatch = Partial<Omit<AppSettings, "inboxDir" | "engineProfileId">>;

export interface GitHubReleaseInfo {
  currentVersion: string;
  latestVersion?: string | null;
  hasUpdate: boolean;
  releaseUrl: string;
  releaseNotes?: string | null;
  publishedAt?: string | null;
  updaterReady: boolean;
  /** 本机平台更新包字节数；清单回退路径下为空。 */
  downloadSize?: number | null;
}

interface DnsResolverInfo {
  ip: string;
  geo: string;
  isMainland: boolean;
  isEdns: boolean;
}

export interface LeakCheckResult {
  nodeId?: string | null;
  exitIpv4?: string | null;
  ipv6Leak?: boolean | null;
  ipv6Status?: "clean" | "proxy_ipv6" | "leaked" | string | null;
  exitIpv6?: string | null;
  ipv6Summary?: string | null;
  matchesVpsIp?: boolean | null;
  dnsLeak?: boolean | null;
  fakeIpIntercepted?: boolean | null;
  dnsResolvers?: DnsResolverInfo[];
  dnsSummary?: string | null;
  checkedAt: string;
}

export interface CarrierSample {
  ts: number;
  rttMs?: number | null;
  lossPct: number;
}

export interface CarrierLineMetrics {
  key: string;
  label: string;
  target: string;
  latestRttMs?: number | null;
  lossPct: number;
  samples: CarrierSample[];
}

export interface CarrierQualitySnapshot {
  nodeId: string;
  updatedAt: number;
  carriers: CarrierLineMetrics[];
  error?: string | null;
}

interface WifiRadioInfo {
  interface: string;
  connected: boolean;
  phyMode?: string | null;
  band: string;
  channel?: number | null;
  channelWidthMhz?: number | null;
  isDfs: boolean;
  rssiDbm?: number | null;
  noiseDbm?: number | null;
  snrDb?: number | null;
  txRateMbps?: number | null;
  rxRateMbps?: number | null;
  signalQuality?: number | null;
  mcsIndex?: number | null;
  security?: string | null;
}

interface ChannelBandCongestion {
  bandLabel: string;
  channels: string;
  neighborCount: number;
  coChannelStrong: number;
  isCurrent: boolean;
  recommended: boolean;
}

interface PingHopStats {
  key: string;
  label: string;
  target: string;
  sent: number;
  received: number;
  lossPct: number;
  minMs?: number | null;
  avgMs?: number | null;
  maxMs?: number | null;
  jitterMs?: number | null;
}

interface BufferbloatStats {
  downlinkMbps?: number | null;
  uplinkMbps?: number | null;
  idleLatencyMs?: number | null;
  loadedLatencyMs?: number | null;
  rpm?: number | null;
  responsivenessGrade?: string | null;
  interfaceName?: string | null;
  testEndpoint?: string | null;
}

interface WifiFinding {
  severity: "P0" | "P1" | "P2" | "OK" | string;
  code: string;
  title: string;
  evidence: string;
  action: string;
  aiRiskSafe: boolean;
}

export interface LocalWifiReport {
  checkedAt: string;
  platform: string;
  gatewayIp?: string | null;
  routerBrand?: string | null;
  routerAdminUrl?: string | null;
  wifiServiceRank?: number | null;
  serviceOrder: string[];
  tunActive: boolean;
  radio: WifiRadioInfo;
  congestion5ghz: ChannelBandCongestion[];
  recommendedChannel?: string | null;
  hops: PingHopStats[];
  bufferbloat?: BufferbloatStats | null;
  score: number | null;
  attribution: string;
  attributionSource: "optimal" | "local_wifi" | "local_bufferbloat" | "wan_or_proxy" | string;
  findings: WifiFinding[];
  error?: string | null;
}

export interface WifiDiagProgress {
  running: boolean;
  mode: "quick" | "deep" | "tune" | string;
  stepIndex: number;
  totalSteps: number;
  percent: number;
  stageLabel: string;
  detail: string;
}

interface WifiFixStep {
  title: string;
  status: "applied" | "skipped" | "failed" | string;
  detail: string;
}

export type WifiFixAction = "auto_tune_all" | "prioritize_wifi" | "reconnect_5ghz" | "flush_dns_cache";

export interface WifiQuickFixResult {
  action: string;
  ok: boolean;
  message: string;
  tunIntact: boolean;
  postBand?: string | null;
  postChannel?: number | null;
  steps: WifiFixStep[];
}

export interface IpIntelKeysStatus {
  abuseipdbConfigured: boolean;
  ipqsConfigured: boolean;
}

export interface IpIntelKeysPatch {
  abuseipdbKey?: string | null;
  ipqsKey?: string | null;
}

interface IpCareGeoCrossCheck {
  provider: string;
  countryCode?: string | null;
  city?: string | null;
  asn?: string | null;
  org?: string | null;
  ok: boolean;
}

interface IpCareDnsblItem {
  zone: string;
  label: string;
  listed: boolean;
  returnCode?: string | null;
  error?: string | null;
}

interface IpCareGoogleRadar {
  source: "ssh" | "local-proxy" | "unavailable" | string;
  googleJumpGl?: string | null;
  youtubePremiumGl?: string | null;
  youtubeMusicGl?: string | null;
  status: "ok" | "drifted" | "cn_locked" | "unavailable" | string;
  summary: string;
}

interface IpCareAiRiskItem {
  key: string;
  name: string;
  status: "clean" | "challenge" | "blocked" | "unavailable" | string;
  httpCode?: number | null;
  region?: string | null;
  detail: string;
}

export interface IpCareFinding {
  severity: "P0" | "P1" | "P2" | "OK" | string;
  code: string;
  title: string;
  evidence: string;
  action: string;
}

export interface IpCareReport {
  nodeId: string;
  ip: string;
  checkedAt: string;
  checkedAtMs: number;
  score: number;
  riskLevel: "clean" | "watch" | "high" | string;
  expectedCountry?: string | null;
  asn?: string | null;
  org?: string | null;
  countryCode?: string | null;
  city?: string | null;
  asnType?: string | null;
  companyType?: string | null;
  isDualIsp?: boolean | null;
  isDatacenter?: boolean | null;
  isProxy?: boolean | null;
  isVpn?: boolean | null;
  isTor?: boolean | null;
  isAbuser?: boolean | null;
  ipapiAbuserScore?: number | null;
  abuseipdbScore?: number | null;
  abuseipdbReports?: number | null;
  ipqsScore?: number | null;
  geoConsistent: boolean;
  geoChecks: IpCareGeoCrossCheck[];
  dnsblChecked: number;
  dnsblListed: number;
  dnsblItems: IpCareDnsblItem[];
  googleRadar: IpCareGoogleRadar;
  aiRisks: IpCareAiRiskItem[];
  port25Outbound: "blocked" | "open" | "unknown" | string;
  findings: IpCareFinding[];
  driftAlerts: string[];
  probeMode: "ssh+local" | "proxy+local" | "local-only" | string;
  error?: string | null;
}

interface IpCareHistoryPoint {
  checkedAtMs: number;
  checkedAt: string;
  score: number;
  riskLevel: "clean" | "watch" | "high" | string;
  googleStatus: "ok" | "drifted" | "cn_locked" | "unavailable" | string;
  dnsblListed: number;
  abuseipdbScore?: number | null;
  ipqsScore?: number | null;
  aiCleanCount: number;
  aiTotalCount: number;
}

export interface IpCareNodeState {
  latest?: IpCareReport | null;
  history: IpCareHistoryPoint[];
}

export interface IpCareStatusEvent {
  running: boolean;
  autoTriggered: boolean;
  nodeId?: string | null;
}

export interface DetectedExitNode {
  host: string;
  vlessPort: number;
  flag: string;
  city: string;
  countryCode?: string | null;
  ispTag: string;
  asn?: string | null;
  org?: string | null;
  proxyName?: string | null;
  mihomoConnected: boolean;
  mihomoMode?: string | null;
  alreadyExists: boolean;
}

export interface CachedDiagnostics {
  aiProbes: AiProbeResult[];
  leakResult?: LeakCheckResult | null;
  auditReport?: AuditReport | null;
  carrierQuality?: CarrierQualitySnapshot | null;
  wifiReport?: LocalWifiReport | null;
  ipCareState?: IpCareNodeState | null;
}

export interface StabilityIncident {
  id: string;
  kind: IncidentKind;
  startedAt: number;
  endedAt?: number | null;
  durationMs: number;
  sleepExcludedMs?: number;
  status: IncidentStatus;
  reasonCode: string;
  reasonSummary: string;
  failedProbes: number;
  logSnippets: string[];
}

interface StabilitySummary {
  uptimePct?: number | null;
  outageCount: number;
  degradedCount: number;
  totalOfflineMs: number;
  totalDegradedMs: number;
  longestOnlineMs: number;
  observedMs: number;
}

export interface StabilitySlot {
  startTs: number;
  endTs: number;
  observed: boolean;
  state?: NodeState | null;
  uptimePct?: number | null;
  avgRttMs?: number | null;
  outageCount: number;
  offlineMs: number;
  degradedMs: number;
}

export interface StabilityCurvePoint {
  ts: number;
  observed: boolean;
  state?: NodeState | null;
  avgRttMs?: number | null;
  p95RttMs?: number | null;
  lossPct: number;
  outageCount: number;
}

export interface StabilityReport {
  nodeId: string;
  range: StabilityRange | string;
  generatedAt: number;
  observedSince?: number | null;
  currentState: NodeState;
  summary: StabilitySummary;
  statusBars: StabilitySlot[];
  curve: StabilityCurvePoint[];
  incidents: StabilityIncident[];
}

export interface StabilityUpdateEvent {
  nodeId: string;
  currentState: NodeState;
  ongoingIncident?: StabilityIncident | null;
  updatedAt: number;
}
