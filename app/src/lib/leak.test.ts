import test from "node:test";
import assert from "node:assert/strict";
import { LEAK_STALE_MS, leakNeedsCheck, leakSummary } from "./leak.ts";

const at = (ms: number) => ({
  nodeId: "n",
  exitIpv4: "203.0.113.1",
  ipv6Leak: false,
  dnsLeak: false,
  dnsSummary: "Fake-IP 已接管 · 解析器：US - Cloudflare",
  matchesVpsIp: true,
  checkedAt: new Date(ms).toISOString(),
});

test("cleared, stale or unparsable leak results trigger an automatic recheck", () => {
  const now = Date.UTC(2026, 11, 11);
  assert.equal(leakNeedsCheck(null, now), true);
  assert.equal(leakNeedsCheck(at(now - 1000), now), false);
  assert.equal(leakNeedsCheck(at(now - LEAK_STALE_MS), now), true);
  assert.equal(leakNeedsCheck({ ...at(now), checkedAt: "bogus" }, now), true);
});

test("unknown leak checks never reuse a prior success or compare with a demo host", () => {
  const device = { mode: "rule", exitIpv4: "203.0.113.1", ipv6Leak: false, dnsLeak: false, dnsSummary: "ok" };
  const missing = { ...at(1000), exitIpv4: null, ipv6Leak: null, dnsLeak: null, dnsSummary: null };
  assert.equal(leakNeedsCheck(at(1000), 500), true);
  assert.deepEqual(leakSummary(device, missing, device.exitIpv4), {
    exitIpv4: null,
    ipv6Leak: null,
    ipv6Status: null,
    exitIpv6: null,
    ipv6Summary: null,
    dnsLeak: null,
    dnsSummary: null,
    matchesVps: null,
  });
  const proxyV6 = { ...at(1000), ipv6Leak: false, ipv6Status: "proxy_ipv6", exitIpv6: "2605:52c0::1", ipv6Summary: "经代理节点 IPv6 出站" };
  assert.equal(leakSummary(device, proxyV6, device.exitIpv4).ipv6Status, "proxy_ipv6");
  assert.equal(leakSummary(device, proxyV6, device.exitIpv4).exitIpv6, "2605:52c0::1");
  assert.equal(leakSummary(device, at(1000), null).matchesVps, null);
  assert.equal(leakSummary({ ...device, mode: "direct" }, at(1000), device.exitIpv4).ipv6Leak, null);
  assert.equal(leakSummary({ ...device, mode: "direct" }, at(1000), device.exitIpv4).dnsLeak, null);
  assert.equal(leakSummary(device, at(1000), device.exitIpv4).matchesVps, true);
  assert.equal(leakSummary(device, at(1000), device.exitIpv4).dnsLeak, false);
});
