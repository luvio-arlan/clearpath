import test from "node:test";
import assert from "node:assert/strict";
import { LEAK_STALE_MS, leakNeedsCheck } from "./leak.ts";

const at = (ms: number) => ({ nodeId: "n", exitIpv4: "203.0.113.1", ipv6Leak: false, matchesVpsIp: true, checkedAt: new Date(ms).toISOString() });

test("cleared, stale or unparsable leak results trigger an automatic recheck", () => {
  const now = Date.UTC(2026, 11, 11);
  assert.equal(leakNeedsCheck(null, now), true);
  assert.equal(leakNeedsCheck(at(now - 1000), now), false);
  assert.equal(leakNeedsCheck(at(now - LEAK_STALE_MS), now), true);
  assert.equal(leakNeedsCheck({ ...at(now), checkedAt: "bogus" }, now), true);
});
