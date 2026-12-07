import test from "node:test";
import assert from "node:assert/strict";
import { clientTotalBytes, summarizeQuota } from "./quota.ts";
import type { ClientQuota, NodeConfig } from "../types/telemetry.ts";

const GIB = 1024 ** 3;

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

test("summarizeQuota uses single client totalBytes when explicit", () => {
  const c = makeClient({ email: "owner", upBytes: 10 * GIB, downBytes: 40 * GIB, totalBytes: 500 * GIB, resetDay: 12 });
  const summary = summarizeQuota(BASE_NODE, [c]);
  assert.equal(summary.usedBytes, 50 * GIB);
  assert.equal(summary.totalBytes, 500 * GIB);
  assert.equal(summary.ownerLabel, "owner");
  assert.equal(summary.resetDay, 12);
  assert.equal(summary.canForecast, true);
});

test("summarizeQuota falls back to node allowance when single client has unlimited totalBytes", () => {
  const c = makeClient({ email: "owner", upBytes: 5 * GIB, downBytes: 15 * GIB, totalBytes: 0 });
  const summary = summarizeQuota(BASE_NODE, [c]);
  assert.equal(summary.usedBytes, 20 * GIB);
  assert.equal(summary.totalBytes, 2000 * GIB);
  assert.equal(summary.ownerLabel, "owner");
});

test("summarizeQuota aggregates multi-client usage against node monthlyTotalGb", () => {
  const c1 = makeClient({ email: "a", upBytes: 10 * GIB, downBytes: 20 * GIB, totalBytes: 100 * GIB });
  const c2 = makeClient({ email: "b", upBytes: 5 * GIB, downBytes: 25 * GIB, totalBytes: 200 * GIB });
  const summary = summarizeQuota(BASE_NODE, [c1, c2]);
  assert.equal(summary.usedBytes, 60 * GIB);
  assert.equal(summary.totalBytes, 2000 * GIB);
  assert.equal(summary.ownerLabel, null);
});

test("clientTotalBytes prefers explicit client allowance over node fallback", () => {
  assert.equal(clientTotalBytes(BASE_NODE, makeClient({ totalBytes: 300 * GIB })), 300 * GIB);
  assert.equal(clientTotalBytes(BASE_NODE, makeClient({ totalBytes: 0 })), 2000 * GIB);
});

test("summarizeQuota falls back to NIC traffic on Route B landing nodes when 3x-ui clients are 0", () => {
  const idleClient = makeClient({ email: "Shared", upBytes: 0, downBytes: 0, totalBytes: 200 * GIB, resetDay: 12 });
  const now = new Date(2026, 11, 4, 12, 0, 0);
  const node = { ...BASE_NODE, monthlyTotalGb: 600, resetDay: 4 };
  const summary = summarizeQuota(
    node,
    [idleClient],
    { netSentTotal: 1.7 * GIB, netRecvTotal: 2.5 * GIB, hostMonthlyBytes: null, uptimeSecs: 36000 },
    now
  );
  assert.equal(summary.source, "nic");
  assert.equal(summary.resetDay, 4);
  assert.equal(summary.canForecast, false);
  assert.equal(summary.usedBytes, 4.2 * GIB);
  assert.equal(summary.totalBytes, 600 * GIB);
  assert.equal(summary.ownerLabel, null);
});

test("summarizeQuota prefers vnstat monthly total and prevents cross-cycle NIC overcount", () => {
  const idleClient = makeClient({ email: "Shared", upBytes: 0, downBytes: 0, totalBytes: 200 * GIB, resetDay: 12 });
  const node = { ...BASE_NODE, monthlyTotalGb: 600, resetDay: 4 };
  // Dec 6 (2 days into cycle) while VPS uptime is 45 days: must trust vnstat, not 45-day boot NIC total
  const crossCycle = summarizeQuota(
    node,
    [idleClient],
    {
      netSentTotal: 150 * GIB,
      netRecvTotal: 150 * GIB,
      hostMonthlyBytes: 8 * GIB,
      uptimeSecs: 45 * 86400,
    },
    new Date(2026, 11, 6, 12, 0, 0)
  );
  assert.equal(crossCycle.source, "vnstat");
  assert.equal(crossCycle.usedBytes, 8 * GIB);
  assert.equal(crossCycle.totalBytes, 600 * GIB);
  assert.equal(crossCycle.resetDay, 4);
  assert.equal(crossCycle.canForecast, true);

  // Same-cycle fresh vnstat install (uptime 10h < 12h elapsed): keeps higher boot NIC total so traffic isn't undercounted
  const freshInstall = summarizeQuota(
    node,
    [idleClient],
    {
      netSentTotal: 1.7 * GIB,
      netRecvTotal: 2.5 * GIB,
      hostMonthlyBytes: 0.1 * GIB,
      uptimeSecs: 10 * 3600,
    },
    new Date(2026, 11, 4, 12, 0, 0)
  );
  assert.equal(freshInstall.source, "vnstat");
  assert.equal(freshInstall.usedBytes, 4.2 * GIB);
});
