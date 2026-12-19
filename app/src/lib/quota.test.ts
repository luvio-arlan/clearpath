import test from "node:test";
import assert from "node:assert/strict";
import { clientTotalBytes, isClientLinkCurrent, maskSubscriptionUrl, summarizeQuota } from "./quota.ts";
import type { ClientQuota, NodeConfig } from "../types/telemetry.ts";

const GB = 1e9;

const BASE_NODE: NodeConfig = {
  id: "node-1",
  name: "LA Dual ISP",
  flag: "🇺🇸",
  city: "Los Angeles",
  ispTag: "Dual ISP",
  host: "203.0.113.88",
  vlessPort: 443,
  panelUrl: "http://203.0.113.88:2053/p",
  sshPort: 22,
  sshUser: "root",
  monthlyTotalGb: 2000,
  resetDay: 25,
  createdAt: "",
  source: "manual",
};

function makeClient(overrides: Partial<ClientQuota>): ClientQuota {
  return {
    email: "alice",
    enable: true,
    upBytes: 0,
    downBytes: 0,
    totalBytes: 0,
    resetDay: 25,
    online: true,
    ...overrides,
  };
}

test("a client QR must close on revocation, rotation or a changed owner", () => {
  const client = makeClient({ subUrl: "sample" });
  const qr = { owner: client.email, url: "sample" };
  assert.equal(isClientLinkCurrent([client], qr), true);
  assert.equal(isClientLinkCurrent([], qr), false);
  assert.equal(isClientLinkCurrent([{ ...client, enable: false }], qr), false);
  assert.equal(isClientLinkCurrent([{ ...client, subUrl: "new" }], qr), false);
  assert.equal(isClientLinkCurrent([{ ...client, email: "other" }], qr), false);
});

test("summarizeQuota uses single client totalBytes when explicit", () => {
  const c = makeClient({ email: "owner", upBytes: 10 * GB, downBytes: 40 * GB, totalBytes: 500 * GB, resetDay: 12 });
  const summary = summarizeQuota(BASE_NODE, [c]);
  assert.equal(summary.usedBytes, 50 * GB);
  assert.equal(summary.totalBytes, 500 * GB);
  assert.equal(summary.ownerLabel, "owner");
  assert.equal(summary.resetDay, 12);
  assert.equal(summary.canForecast, true);
});

test("summarizeQuota falls back to node allowance when single client has unlimited totalBytes", () => {
  const c = makeClient({ email: "owner", upBytes: 5 * GB, downBytes: 15 * GB, totalBytes: 0 });
  const summary = summarizeQuota(BASE_NODE, [c]);
  assert.equal(summary.usedBytes, 20 * GB);
  assert.equal(summary.totalBytes, 2000 * GB);
  assert.equal(summary.ownerLabel, "owner");
});

test("summarizeQuota aggregates multi-client usage against node monthlyTotalGb", () => {
  const c1 = makeClient({ email: "a", upBytes: 10 * GB, downBytes: 20 * GB, totalBytes: 100 * GB });
  const c2 = makeClient({ email: "b", upBytes: 5 * GB, downBytes: 25 * GB, totalBytes: 200 * GB });
  const summary = summarizeQuota(BASE_NODE, [c1, c2]);
  assert.equal(summary.usedBytes, 60 * GB);
  assert.equal(summary.totalBytes, 2000 * GB);
  assert.equal(summary.ownerLabel, null);
});

test("clientTotalBytes prefers explicit client allowance over node fallback", () => {
  assert.equal(clientTotalBytes(BASE_NODE, makeClient({ totalBytes: 300 * GB })), 300 * GB);
  assert.equal(clientTotalBytes(BASE_NODE, makeClient({ totalBytes: 0 })), 2000 * GB);
});

test("summarizeQuota falls back to NIC traffic on Route B landing nodes when 3x-ui clients are 0", () => {
  const idleClient = makeClient({ email: "Shared", upBytes: 0, downBytes: 0, totalBytes: 200 * GB, resetDay: 12 });
  const now = new Date(2026, 11, 4, 12, 0, 0);
  const node = { ...BASE_NODE, monthlyTotalGb: 600, resetDay: 4 };
  const summary = summarizeQuota(node, [idleClient], { netSentTotal: 1.7 * GB, netRecvTotal: 2.5 * GB, hostMonthlyBytes: null, uptimeSecs: 36000 }, now);
  assert.equal(summary.source, "nic");
  assert.equal(summary.resetDay, 4);
  assert.equal(summary.canForecast, false);
  assert.equal(summary.usedBytes, 4.2 * GB);
  assert.equal(summary.totalBytes, 600 * GB);
  assert.equal(summary.ownerLabel, null);
});

test("summarizeQuota prefers vnstat monthly total and prevents cross-cycle NIC overcount", () => {
  const idleClient = makeClient({ email: "Shared", upBytes: 0, downBytes: 0, totalBytes: 200 * GB, resetDay: 12 });
  const node = { ...BASE_NODE, monthlyTotalGb: 600, resetDay: 4 };
  const crossCycle = summarizeQuota(
    node,
    [idleClient],
    {
      netSentTotal: 150 * GB,
      netRecvTotal: 150 * GB,
      hostMonthlyBytes: 8 * GB,
      uptimeSecs: 45 * 86400,
    },
    new Date(2026, 11, 6, 12, 0, 0),
  );
  assert.equal(crossCycle.source, "vnstat");
  assert.equal(crossCycle.usedBytes, 8 * GB);
  assert.equal(crossCycle.totalBytes, 600 * GB);
  assert.equal(crossCycle.resetDay, 4);
  assert.equal(crossCycle.canForecast, true);

  const freshInstall = summarizeQuota(
    node,
    [idleClient],
    {
      netSentTotal: 1.7 * GB,
      netRecvTotal: 2.5 * GB,
      hostMonthlyBytes: 0.1 * GB,
      uptimeSecs: 10 * 3600,
    },
    new Date(2026, 11, 4, 12, 0, 0),
  );
  assert.equal(freshInstall.source, "vnstat");
  assert.equal(freshInstall.usedBytes, 4.2 * GB);
});

test("maskSubscriptionUrl hides the path while preserving the service origin and long ID suffix", () => {
  assert.equal(maskSubscriptionUrl("http://203.0.113.88:2096/054smussegxzsc54/b18279d083034955"), "http://203.0.113.88:2096/••••4955");
  assert.equal(maskSubscriptionUrl("http://203.0.113.88:2096/mihomo/b18279d083034955"), "http://203.0.113.88:2096/••••4955");
  assert.equal(maskSubscriptionUrl("not-a-valid-url-token-1234"), "••••");
});

test("masked links never expose short tokens, private query parameters or malformed input", () => {
  const origin = "https://example.invalid";
  for (const raw of [`${origin}/abc`, `${origin}/abc/?key=short#abc`, "abc", "mailto:abc"]) {
    assert.ok(!/abc|short/.test(maskSubscriptionUrl(raw)));
  }
});
