import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAiDeployPrompt,
  buildAiRepairPrompt,
  buildIpCareAppealSummary,
  buildIpCarePrompt,
  buildWifiOptimizePrompt,
  describePanelTransport,
  ipCareScore,
  partitionAudit,
  summarizeAudit,
} from "./diagnostic.ts";
import type { IpCareReport, LocalWifiReport, NodeConfig, ProxySnapshot, TelemetrySnapshot } from "../types/telemetry";
import { createNodeSnapshots, createTelemetryStores, replaySnapshot, withNodeResult } from "./nodeResults.ts";

const SAMPLE_NODE: NodeConfig = {
  id: "node-us-la",
  name: "🇺🇸 Los Angeles · Dual ISP",
  flag: "🇺🇸",
  city: "Los Angeles",
  ispTag: "Dual ISP",
  host: "203.0.113.88",
  vlessPort: 443,
  panelUrl: "http://203.0.113.88:2053/demo",
  sshPort: 22,
  sshUser: "root",
  monthlyTotalGb: 2000,
  resetDay: 25,
  createdAt: "2026-01-01T00:00:00Z",
  source: "manual",
};

const ANOMALY_IP_CARE: IpCareReport = {
  nodeId: "node-us-la",
  ip: "203.0.113.88",
  checkedAt: "2026-12-03T10:00:00Z",
  checkedAtMs: 1796292000000,
  score: 52,
  riskLevel: "high",
  expectedCountry: "US",
  asn: "AS174",
  org: "Cogent Residential",
  countryCode: "US",
  city: "Los Angeles",
  asnType: "isp",
  companyType: "isp",
  isDualIsp: true,
  isDatacenter: false,
  isProxy: false,
  isVpn: false,
  isTor: false,
  isAbuser: false,
  ipapiAbuserScore: 0.01,
  abuseipdbScore: 12,
  abuseipdbReports: 2,
  ipqsScore: 48,
  geoConsistent: true,
  geoChecks: [
    { provider: "ipapi.is", countryCode: "US", city: "Los Angeles", asn: "AS174", org: "Cogent", ok: true },
    { provider: "ipinfo.io", countryCode: "US", city: "Los Angeles", asn: "AS174", org: "Cogent", ok: true },
  ],
  dnsblChecked: 5,
  dnsblListed: 1,
  dnsblItems: [{ zone: "zen.spamhaus.org", label: "Spamhaus ZEN", listed: true, returnCode: "127.0.0.4", error: null }],
  googleRadar: {
    source: "ssh",
    googleJumpGl: "CN",
    youtubePremiumGl: "CN",
    youtubeMusicGl: "US",
    status: "cn_locked",
    summary: "Google 搜索与 YouTube Premium 识别为 CN（地区判定异常）",
  },
  aiRisks: [
    { key: "claude", name: "Claude", status: "challenge", httpCode: 403, region: "US", detail: "CF Challenge" },
    { key: "chatgpt", name: "ChatGPT", status: "clean", httpCode: 200, region: "US", detail: "OK" },
  ],
  port25Outbound: "blocked",
  findings: [
    {
      severity: "P0",
      code: "google_cn_locked",
      title: "Google 地区判定为 CN",
      evidence: "Jump=CN / YT Prem=CN",
      action: "提交 Google 位置纠偏表单并排查客户端定位泄露",
    },
  ],
  driftAlerts: ["Google 区域由 US 漂移至 CN"],
  probeMode: "ssh+local",
  error: null,
};

test("describePanelTransport distinguishes secure and plaintext modes", () => {
  assert.equal(describePanelTransport(""), null);
  assert.equal(describePanelTransport(undefined), null);
  assert.equal(describePanelTransport("ssh-tunnel")?.secure, true);
  assert.equal(describePanelTransport("tls")?.secure, true);
  assert.equal(describePanelTransport("paused")?.secure, true);
  assert.equal(describePanelTransport("plaintext")?.secure, false);
});

test("buildAiDeployPrompt adapts handoff script and Clearpath inbox path for Windows vs macOS", () => {
  const macPrompt = buildAiDeployPrompt("macos");
  assert.match(macPrompt, /clearpath/);
  assert.doesNotMatch(macPrompt, /native-isp-vps/);
  assert.match(macPrompt, /~\/\.local\/share\/clearpath\/inbox\//);
  assert.match(macPrompt, /cockpit-handoff\.sh/);
  assert.doesNotMatch(macPrompt, /cockpit-handoff\.ps1/);

  const winPrompt = buildAiDeployPrompt("windows");
  assert.match(winPrompt, /clearpath/);
  assert.doesNotMatch(winPrompt, /native-isp-vps/);
  assert.match(winPrompt, /%USERPROFILE%\\\.local\\share\\clearpath\\inbox\\/);
  assert.match(winPrompt, /cockpit-handoff\.ps1/);

  assert.doesNotMatch(buildAiRepairPrompt(SAMPLE_NODE, null, null), /native-isp-vps/);
  assert.doesNotMatch(buildIpCarePrompt(SAMPLE_NODE, ANOMALY_IP_CARE), /native-isp-vps/);
});

test("buildWifiOptimizePrompt adapts baseline guidance for Windows without report", () => {
  const macPrompt = buildWifiOptimizePrompt(null, null, "macos");
  assert.match(macPrompt, /mac-wifi-diag\.sh/);

  const winPrompt = buildWifiOptimizePrompt(null, null, "windows");
  assert.match(winPrompt, /netsh wlan show interfaces/);
  assert.doesNotMatch(winPrompt, /mac-wifi-diag\.sh/);
});

test("buildAiRepairPrompt appends sanitized IP care anomaly section when drifted or listed", () => {
  const prompt = buildAiRepairPrompt(SAMPLE_NODE, null, null, null, ANOMALY_IP_CARE);
  assert.match(prompt, /### IP 养护体检异常/);
  assert.match(prompt, /cn_locked/);
  assert.match(prompt, /Spamhaus ZEN/);
  assert.match(prompt, /Stage 5/);

  const cleanReport: IpCareReport = {
    ...ANOMALY_IP_CARE,
    score: 98,
    riskLevel: "clean",
    dnsblListed: 0,
    dnsblItems: [],
    googleRadar: {
      source: "ssh",
      googleJumpGl: "US",
      youtubePremiumGl: "US",
      youtubeMusicGl: "US",
      status: "ok",
      summary: "正常",
    },
    aiRisks: [{ key: "claude", name: "Claude", status: "clean", httpCode: 200, region: "US", detail: "OK" }],
    findings: [{ severity: "OK", code: "ip_clean", title: "健康", evidence: "ok", action: "保持" }],
    driftAlerts: [],
  };
  const cleanPrompt = buildAiRepairPrompt(SAMPLE_NODE, null, null, null, cleanReport);
  assert.doesNotMatch(cleanPrompt, /### IP 养护体检异常/);
});

test("buildIpCareAppealSummary and buildIpCarePrompt format structured geolocation details", () => {
  const appeal = buildIpCareAppealSummary(SAMPLE_NODE, ANOMALY_IP_CARE);
  assert.match(appeal, /IP Address: 203\.0\.113\.88/);
  assert.match(appeal, /AS174 \/ Cogent Residential/);
  assert.match(appeal, /Expected Location: US \/ Los Angeles/);
  assert.match(appeal, /Google Search\/Jump=CN/);
  assert.match(appeal, /ipapi\.is: US, Los Angeles/);

  const ipPrompt = buildIpCarePrompt(SAMPLE_NODE, ANOMALY_IP_CARE);
  assert.match(ipPrompt, /Stage 5/);
  assert.match(ipPrompt, /Spamhaus ZEN/);
  assert.match(ipPrompt, /Claude=challenge/);
});

test("AI exports omit credentials in legacy errors, findings and raw SSH output", () => {
  const secret = `password=PRIVATE_P Bearer PRIVATE_B {"apiKey":"PRIVATE K"} api_token='PRIVATE T'`;
  const node = { ...SAMPLE_NODE, name: secret, host: "private.host.example" };
  const [finding] = ANOMALY_IP_CARE.findings;
  assert.ok(finding);
  const report = {
    ...ANOMALY_IP_CARE,
    org: secret,
    error: `${node.host}: ${secret}`,
    findings: [{ ...finding, evidence: secret, action: secret }],
  };
  const audit = {
    nodeId: node.id,
    score: 0,
    checkedAt: "",
    error: secret,
    items: [{ key: "dns", label: "DNS", actual: secret, expected: secret, passed: false, severity: "critical" }],
  };
  for (const prompt of [
    buildIpCarePrompt(node, report),
    buildAiRepairPrompt(node, null, audit, null, report),
    buildAiRepairPrompt(node, null, { ...audit, items: [] }),
  ]) {
    assert.doesNotMatch(prompt, /PRIVATE|private\.host|38\.55\.142\.88/);
  }
  for (const org of ['{"api_key": "PRIVATE KEY"}', "Authorization: Bearer PRIVATE", "Password=PRIVATE WORDS"]) {
    assert.doesNotMatch(buildIpCarePrompt(node, { ...report, error: null, org }), /PRIVATE|WORDS/);
  }
  assert.doesNotMatch(buildAiRepairPrompt({ ...node, id: "other" }, null, audit, null, report), /cn_locked|未通过项/);
});

test("unavailable and legacy failed IP reports do not render a zero risk score", () => {
  for (const riskLevel of ["unknown", "high"]) {
    const failed = { ...ANOMALY_IP_CARE, riskLevel, error: "no intelligence", score: 0 };
    assert.equal(ipCareScore(failed), null);
    const prompt = buildIpCarePrompt(SAMPLE_NODE, failed);
    assert.match(prompt, /评分：不可用/);
    assert.doesNotMatch(prompt, /0\/100/);
  }
  assert.equal(ipCareScore({ ...ANOMALY_IP_CARE, riskLevel: "unknown" }), null);
  assert.equal(ipCareScore({ ...ANOMALY_IP_CARE, score: 0 }), 0);
});

test("unknown audit checks are neutral for current and cached reports", () => {
  const field = { key: "dns", label: "DNS", passed: true, severity: "critical", expected: "", actual: "未探测（VPS 缺少 python3 / dig）" };
  const audit = {
    nodeId: SAMPLE_NODE.id,
    checkedAt: "",
    score: 25,
    items: [field, { ...field, key: "bt_block", label: "BT", actual: "无法核验", passed: false }, { ...field, key: "other", passed: null }],
  };
  assert.deepEqual(summarizeAudit(audit), { checked: 0, passed: 0, unknown: 3, score: null });
  assert.doesNotMatch(buildAiRepairPrompt(SAMPLE_NODE, null, audit), /未通过/);
  const mixed = {
    ...audit,
    items: [...audit.items, { ...field, actual: "可达" }, { ...field, key: "bt_block", label: "BT 阻断", actual: "未配置", passed: false }],
  };
  assert.deepEqual(summarizeAudit(mixed), { checked: 2, passed: 1, unknown: 3, score: 50 });
  assert.match(buildAiRepairPrompt(SAMPLE_NODE, null, mixed), /\[未通过\] BT 阻断/);
});

test("node reports survive pre-activation delivery, late replies and slower startup hydration", () => {
  let results = withNodeResult(new Map<string, string>(), "new", "new report");
  results = withNodeResult(results, "old", "late reply");
  results = withNodeResult(results, "new", "old cache", true);
  assert.equal(results.get("new"), "new report");
  assert.equal(results.get("unseen"), undefined);
  const latest = new Map([["new", { timestamp: 12 }]]);
  const timestamp = (result: { timestamp: number }) => result.timestamp;
  assert.equal(withNodeResult(latest, "new", { timestamp: 11 }, false, timestamp), latest);
  assert.equal(withNodeResult(latest, "new", { timestamp: 13 }, false, timestamp).get("new")?.timestamp, 13);
});

test("telemetry caches the latest sample off-page and only wakes subscribers of that node", () => {
  const deleted = new Set<string>();
  const snapshots = createNodeSnapshots<{ timestamp: number; value: number }>(deleted);
  const seen: Array<number | null> = [];
  const read = () => snapshots.read("local")?.value ?? null;
  const record = () => seen.push(read());
  const stop = snapshots.subscribe("local", record);
  snapshots.store("local", { timestamp: 10, value: 1 });
  snapshots.store("other", { timestamp: 11, value: 2 });
  snapshots.store("local", { timestamp: 9, value: 3 });
  snapshots.store("local", { timestamp: 11, value: 4 }, true);
  assert.deepEqual(seen, [1]);
  stop();
  for (let i = 11; i <= 10_000; i++) snapshots.store("local", { timestamp: i, value: i });
  assert.deepEqual(seen, [1]);
  assert.equal(read(), 10_000);
  const stopAgain = snapshots.subscribe("local", record);
  snapshots.store("local", { timestamp: 10_000, value: 10_001 });
  deleted.add("local");
  snapshots.remove("local");
  snapshots.store("local", { timestamp: 10_002, value: 10_002 });
  assert.deepEqual(seen, [1, 10_001, null]);
  assert.equal(read(), null);
  assert.equal(snapshots.read("other")?.value, 2);
  stopAgain();
});

test("late telemetry reads respect same-sample patches, node boundaries and newer timestamps", () => {
  const snapshots = createNodeSnapshots<{ timestamp: number; value: number }>(new Set());
  const sample = { timestamp: 10, value: 1 };
  const patched = { ...sample, value: 2 };
  const resume = snapshots.beginRead();
  snapshots.store("local", patched);
  resume("local", sample);
  assert.equal(snapshots.read("local"), patched);
  const duplicate = snapshots.beginRead();
  snapshots.store("local", patched);
  duplicate("local", sample);
  assert.equal(snapshots.read("local"), patched);

  const refresh = snapshots.beginRead();
  snapshots.store("other", patched);
  refresh("local", sample);
  assert.equal(snapshots.read("local"), sample);
  const earlier = snapshots.beginRead();
  snapshots.beginRead()("local", patched);
  earlier("local", sample);
  assert.equal(snapshots.read("local"), patched);
  const delayed = snapshots.beginRead();
  snapshots.store("local", sample);
  const newer = { timestamp: 11, value: 3 };
  delayed("local", newer);
  assert.equal(snapshots.read("local"), newer);
});

test("telemetry replay accepts an empty cache and bounds retries on rejection", async () => {
  const waits: number[] = [];
  const wait = async (ms: number) => {
    waits.push(ms);
  };
  const empty = await replaySnapshot(
    async () => null,
    () => true,
    wait,
  );
  assert.equal(empty, null);
  assert.deepEqual(waits, []);
  let attempts = 0;
  const busy = async () => {
    attempts++;
    throw new Error("busy");
  };
  await assert.rejects(
    replaySnapshot(busy, () => true, wait),
    /busy/,
  );
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [250, 1000]);
  let waiting = true;
  const stopped = await replaySnapshot(
    busy,
    () => waiting,
    async () => {
      waiting = false;
    },
  );
  assert.equal(stopped, null);
  assert.equal(attempts, 4);
});

test("one telemetry listener per window, renewed on return, never restored by a stale cleanup", () => {
  const transitions: boolean[] = [];
  const store = createNodeSnapshots(new Set<string>(), (publish) => {
    transitions.push(true);
    publish("local", { timestamp: transitions.length });
    return () => transitions.push(false);
  });
  const a = store.subscribe("local", () => {});
  const b = store.subscribe("other", () => {});
  a();
  assert.deepEqual(transitions, [true]);
  b();
  const c = store.subscribe("local", () => {});
  a();
  assert.equal(store.read("local")?.timestamp, 3);
  c();
  assert.deepEqual(transitions, [true, false, true, false]);
});

test("partitionAudit puts failures before unverifiable items and folds passes", () => {
  const item = (key: string, passed: boolean, actual = "x") => ({ key, label: key, passed, actual, expected: "y", severity: "warn" });
  const { attention, passed } = partitionAudit([item("a", true), item("bt_block", true, "无法核验"), item("c", false), item("d", true)]);
  assert.deepEqual(
    attention.map((i) => i.key),
    ["c", "bt_block"],
  );
  assert.deepEqual(
    passed.map((i) => i.key),
    ["a", "d"],
  );
});

test("buildAiRepairPrompt appends only warn/panic log lines and still strips the node host", () => {
  const node = { ...SAMPLE_NODE, host: "203.0.113.9" };
  const prompt = buildAiRepairPrompt(node, null, null, null, null, [
    "2026-12-03 10:00:00 [info] clearpath v1.0.0 starting",
    "2026-12-03 10:00:05 [warn] ssh audit: connect 203.0.113.9 refused",
  ]);
  assert.match(prompt, /本机最近异常日志/);
  assert.doesNotMatch(prompt, /\[info\]/);
  assert.doesNotMatch(prompt, /203\.0\.113\.9/);
});

test("AI diagnostic exports redact IPv6 literals, headers, query keys and PEM bodies", () => {
  const prompt = buildAiRepairPrompt(SAMPLE_NODE, null, null, null, null, [
    "[warn] at 10:15:31: 2001:db8::42 [fe80::7%en0] 2001:db8:0:1:2:3:4:5 ::ffff:192.0.2.7",
    "[warn] Authorization: Basic PRIVATE_BASIC",
    "[warn] X-Api-Key: PRIVATE_HEADER",
    "[warn] /path?key=PRIVATE_QUERY",
    "[warn] /path?token=PRIVATE_TOKEN",
    "[warn] -----BEGIN OPENSSH PRIVATE KEY-----\n[warn] PRIVATE_PEM\n[warn] -----END OPENSSH PRIVATE KEY-----",
    "[info] -----BEGIN PRIVATE KEY-----",
    "[warn] PRIVATE_SPLIT_PEM",
    "[info] -----END PRIVATE KEY-----",
  ]);
  assert.match(prompt, /10:15:31/);
  assert.equal(prompt.match(/\[IP 已隐藏\]/g)?.length, 4);
  assert.doesNotMatch(prompt, /PRIVATE_|2001:|fe80:|192\.0\.2/);
});

test("adjacent IPv6 addresses retain the separators and time in diagnostic exports", () => {
  const prompt = buildAiRepairPrompt(SAMPLE_NODE, null, null, null, null, ["[warn] 09:06:31 [2001:db8::a],::1,fe80::1%en0"]);
  assert.ok(prompt.includes("09:06:31 [[IP 已隐藏]],[IP 已隐藏],[IP 已隐藏]"));
});

test("buildAiRepairPrompt includes sanitized stability outage summary and strips secrets/IPs", () => {
  const stability = {
    nodeId: SAMPLE_NODE.id,
    range: "7d" as const,
    generatedAt: 1_700_000_000_000,
    observedSince: 1_699_400_000_000,
    currentState: "online" as const,
    summary: {
      uptimePct: 99.45,
      outageCount: 1,
      degradedCount: 0,
      totalOfflineMs: 420_000,
      totalDegradedMs: 0,
      longestOnlineMs: 360_000_000,
      observedMs: 500_000_000,
    },
    statusBars: [],
    curve: [],
    incidents: [
      {
        id: "inc-1",
        kind: "offline" as const,
        startedAt: 1_699_900_000_000,
        endedAt: 1_699_900_420_000,
        durationMs: 420_000,
        sleepExcludedMs: 0,
        status: "resolved" as const,
        reasonCode: "tun_fake_syn_blocked",
        reasonSummary: "全端口探测超时（已拦截本地 TUN 伪造握手）",
        failedProbes: 18,
        logSnippets: ["[Offline] 203.0.113.88 timeout token=PRIVATE_TOK", "[Offline] panel HEAD failed on 198.51.100.7"],
      },
    ],
  };

  const prompt = buildAiRepairPrompt(SAMPLE_NODE, null, null, null, null, [], stability);
  assert.match(prompt, /节点稳定性与近期断线记录/);
  assert.match(prompt, /99\.45%/);
  assert.match(prompt, /全端口探测超时/);
  assert.doesNotMatch(prompt, /203\.0\.113\.88|198\.51\.100\.7|PRIVATE_TOK/);

  const wrongNode = buildAiRepairPrompt({ ...SAMPLE_NODE, id: "other" }, null, null, null, null, [], stability);
  assert.doesNotMatch(wrongNode, /节点稳定性与近期断线记录/);
});

test("diagnostic guidance avoids requesting passwords and strips non-HTTP links and session headers", () => {
  const wifi = buildWifiOptimizePrompt(null, null, "macos");
  assert.doesNotMatch(wifi, /提供网关密码|海外 AI 工具/);
  assert.match(wifi, /--quick/);
  const logs = ["ss", "vmess", "trojan", "hysteria2", "tuic", "socks5", "wireguard", "ssh", "ftp"].map((scheme) => `[warn] ${scheme}://PRIVATE_INPUT`);
  logs.push("[warn] Cookie: id=PRIVATE_SESSION", "[warn] Set-Cookie: id=PRIVATE_SESSION", "[warn] uuid: PRIVATE_ID", "[warn] /x?access_token=PRIVATE_QUERY");
  assert.doesNotMatch(buildAiRepairPrompt(SAMPLE_NODE, null, null, null, null, logs), /PRIVATE/);
});

test("missing Wi-Fi measurements do not create a numeric score or expose raw errors", () => {
  const radio: LocalWifiReport = {
    checkedAt: "",
    platform: "macos",
    serviceOrder: [],
    tunActive: false,
    radio: { interface: "", connected: false, band: "unknown", isDfs: false },
    congestion5ghz: [],
    hops: [],
    score: null,
    attribution: "样本不足",
    attributionSource: "unknown",
    findings: [],
    error: "PRIVATE_ERROR",
  };
  for (const prompt of [buildWifiOptimizePrompt(radio, null), buildAiRepairPrompt(SAMPLE_NODE, null, null, radio)]) {
    assert.match(prompt, /未测得/);
    assert.doesNotMatch(prompt, /null\/100|0\/100|PRIVATE_ERROR/);
  }
});

test("the proxy stream keeps host history out of the overview and ignores stale projections on a full reader", () => {
  const listeners = new Map<boolean, (id: string, next: ProxySnapshot) => void>();
  const stores = createTelemetryStores(new Set(), (local, store) => {
    listeners.set(local, store);
    return () => {
      listeners.delete(local);
    };
  });
  const sample = { nodeId: "a", timestamp: 1, history: [{ ts: 1 }], clients: [{ email: "private" }], localShield: { mode: "direct" } } as TelemetrySnapshot;
  const close = stores.proxy.subscribe("a", () => {});
  listeners.get(true)?.("a", sample);
  assert.deepEqual(Object.keys(stores.proxy.read("a") ?? {}).sort(), ["localShield", "nodeId", "subscription", "timestamp"]);
  const finish = stores.full.subscribe("a", () => {});
  close();
  const send = listeners.get(false);
  assert.ok(send);
  send("a", sample);
  send("a", { nodeId: "a", timestamp: 2, localShield: sample.localShield });
  assert.equal(stores.full.read("a"), sample);
  const publish = stores.beginRead();
  const newer = { ...sample, timestamp: 3 };
  send("a", newer);
  publish("a", { ...sample, timestamp: 3 });
  assert.equal(stores.full.read("a"), newer);
  assert.equal(stores.proxy.read("a")?.timestamp, 3);
  stores.remove("a");
  assert.equal(stores.full.read("a"), null);
  assert.equal(stores.proxy.read("a"), null);
  finish();
  assert.equal(listeners.size, 0);
});

test("a shared telemetry listener falls back to the proxy stream after the last full reader leaves", () => {
  const changes: string[] = [];
  const deleted = new Set<string>();
  const stores = createTelemetryStores(deleted, (proxyOnly) => {
    changes.push(proxyOnly ? "proxy" : "full");
    return () => changes.push("stop");
  });
  const offFull = stores.full.subscribe("a", () => {});
  const offProxy = stores.proxy.subscribe("a", () => {});
  const offOther = stores.full.subscribe("b", () => {});
  offFull();
  assert.deepEqual(changes, ["full"]);
  offOther();
  assert.deepEqual(changes, ["full", "stop", "proxy"]);
  const sample = { nodeId: "a", timestamp: 7, localShield: { mode: "rule" } } as ProxySnapshot;
  const read = stores.beginRead();
  const patch = { ...sample, localShield: { ...sample.localShield, mode: "direct" } };
  stores.store("a", patch);
  read("a", sample);
  assert.equal(stores.proxy.read("a"), patch);
  assert.equal(stores.full.read("a"), null);
  deleted.add("a");
  stores.remove("a");
  read("a", sample);
  assert.equal(stores.proxy.read("a"), null);
  offProxy();
  assert.deepEqual(changes, ["full", "stop", "proxy", "stop"]);
});
