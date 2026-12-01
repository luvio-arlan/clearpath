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
  host: "38.55.142.88",
  vlessPort: 443,
  panelUrl: "http://38.55.142.88:2053/p",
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
  const c = makeClient({ email: "owner", upBytes: 10 * GIB, downBytes: 40 * GIB, totalBytes: 500 * GIB });
  const summary = summarizeQuota(BASE_NODE, [c]);
  assert.equal(summary.usedBytes, 50 * GIB);
  assert.equal(summary.totalBytes, 500 * GIB);
  assert.equal(summary.ownerLabel, "owner");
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
