import test from "node:test";
import assert from "node:assert/strict";
import {
  applyConfigPreset,
  describeGuards,
  describeRuntimeGuards,
  detectConfigPreset,
  repairGuards,
  restoreSafeMode,
  safeModeChanges,
  summarizeExpertOverrides,
} from "./configPresets.ts";
import { DEFAULT_CUSTOM_CONFIG } from "./subscription.ts";

test("config presets round-trip cleanly and preserve user rules, chains, and bypass", () => {
  const custom = {
    ...DEFAULT_CUSTOM_CONFIG,
    mixedPort: 7899,
    customRules: ["DOMAIN-SUFFIX,openai.com,PROXY"],
    extraYaml: "hosts:\n  a.local: 10.0.0.1",
    bypass: [{ kind: "suffix", value: "corp.local", dns: [], enabled: true, note: "" }],
    chains: [{ relay: "HK", landing: "US", enabled: true }],
  };

  const clean = applyConfigPreset(custom, "clean");
  assert.equal(detectConfigPreset(clean), "clean");
  assert.equal(clean.mixedPort, 7899);
  assert.deepEqual(clean.customRules, custom.customRules);
  assert.equal(clean.bypass.length, 1);
  assert.equal(clean.chains.length, 1);

  const compat = applyConfigPreset(clean, "compat");
  assert.equal(detectConfigPreset(compat), "compat");
  assert.equal(compat.blockQuic, false);

  const shared = applyConfigPreset({ ...compat, allowLan: true }, "clean");
  assert.equal(detectConfigPreset(shared), "clean");
  assert.equal(shared.allowLan, true, "LAN sharing is an independent toggle, presets keep it");

  assert.equal(detectConfigPreset({ ...clean, ipv6: true }), "custom");
  assert.equal(summarizeExpertOverrides(clean), `端口 7899 · Fake-IP · TUN ${clean.tunStack} · 附加 YAML`);
});

test("presets only touch guard fields and keep the user's DNS, fingerprint and TUN stack", () => {
  const tuned = {
    ...DEFAULT_CUSTOM_CONFIG,
    ipv6: true,
    directDns: ["https://doh.pub/dns-query"],
    proxyDns: ["https://dns.google/dns-query"],
    clientFingerprint: "safari",
    tunStack: "gvisor",
    findProcessMode: "off",
  };
  const clean = applyConfigPreset(tuned, "clean");
  assert.equal(clean.ipv6, false);
  assert.deepEqual(clean.directDns, tuned.directDns);
  assert.deepEqual(clean.proxyDns, tuned.proxyDns);
  assert.equal(clean.clientFingerprint, "safari");
  assert.equal(clean.tunStack, "gvisor");
  assert.equal(clean.findProcessMode, "off");
});

test("guard verdict separates the deliberate QUIC trade-off from real exposure", () => {
  const clean = applyConfigPreset(DEFAULT_CUSTOM_CONFIG, "clean");
  assert.equal(describeGuards(clean).verdict, "all");
  assert.equal(describeGuards(applyConfigPreset(clean, "compat")).verdict, "quic-open");
  assert.equal(describeGuards({ ...clean, ipv6: true }).verdict, "exposed");
  assert.equal(describeGuards({ ...clean, ipv6: true, blockQuic: false }).verdict, "exposed");
  assert.equal(describeGuards(clean).items.filter((g) => g.on).length, 6);
});

test("safe mode restores kernel defaults but keeps user-owned rules, chains, port and takeover", () => {
  const messy = {
    ...DEFAULT_CUSTOM_CONFIG,
    mixedPort: 7899,
    allowLan: true,
    tunEnable: false,
    ipv6: true,
    blockQuic: false,
    proxyDns: ["https://dns.example/dns-query"],
    extraYaml: "hosts: {}",
    fakeIpFilter: ["*.corp.internal"],
    customRules: ["DOMAIN,a.com,DIRECT"],
    chains: [{ relay: "HK", landing: "US", enabled: true }],
  };
  assert.deepEqual(safeModeChanges(messy), ["IPv6 防泄露", "DNS 防泄露", "QUIC 拦截", "附加 YAML（将清空）"]);
  const safe = restoreSafeMode(messy);
  assert.deepEqual(safeModeChanges(safe), []);
  assert.equal(describeGuards(safe).verdict, "all");
  assert.equal(detectConfigPreset(safe), "clean");
  assert.equal(safe.extraYaml, "");
  assert.deepEqual([safe.mixedPort, safe.allowLan, safe.tunEnable], [7899, true, false]);
  assert.deepEqual(safe.fakeIpFilter, messy.fakeIpFilter);
  assert.deepEqual(safe.customRules, messy.customRules);
  assert.deepEqual(safe.chains, messy.chains);
  assert.deepEqual(safeModeChanges(DEFAULT_CUSTOM_CONFIG), []);
});

test("runtime guards count only known flags and list disabled protections", () => {
  const base = { connected: true, direct: false, fakeIpEnabled: true, ipv6Disabled: true, quicBlocked: true, tcpConcurrent: true };
  const all = describeRuntimeGuards(base);
  assert.equal(all.level, "ok");
  assert.equal(all.onCount, 4);
  assert.equal(all.knownCount, 4);
  assert.deepEqual(all.missing, []);

  const quicOff = describeRuntimeGuards({ ...base, quicBlocked: false });
  assert.equal(quicOff.level, "warn");
  assert.deepEqual(quicOff.missing, ["quic"]);
  assert.equal(quicOff.onCount, 3);

  const unknown = describeRuntimeGuards({ ...base, fakeIpEnabled: null, tcpConcurrent: undefined });
  assert.equal(unknown.knownCount, 2);
  assert.equal(unknown.onCount, 2);
  assert.equal(unknown.level, "unknown", "unread flags are not treated as disabled");
  assert.deepEqual(unknown.missing, []);

  assert.equal(describeRuntimeGuards({ ...base, connected: false }).level, "off");
  assert.equal(describeRuntimeGuards({ ...base, direct: true }).level, "off");
});

test("repair touches only explicitly disabled guards, preserving overrides", () => {
  const cfg = {
    ...DEFAULT_CUSTOM_CONFIG,
    extraYaml: "log-level: warning",
    cnDirect: false,
    bypassLan: false,
    tunMtu: 1400,
    ipv6: true,
    blockQuic: false,
    tcpConcurrent: false,
    dnsEnable: false,
    dnsEnhancedMode: "redir-host" as const,
  };
  assert.deepEqual(repairGuards(cfg, []), cfg);
  assert.deepEqual(repairGuards(cfg, ["quic"]), { ...cfg, blockQuic: true });
  assert.deepEqual(repairGuards(cfg, ["ipv6", "fakeIp", "tcp"]), { ...cfg, ipv6: false, dnsEnable: true, dnsEnhancedMode: "fake-ip", tcpConcurrent: true });
});

test("all 81 combinations require four verified protections for green", () => {
  const flags = [true, false, null];
  for (const fakeIpEnabled of flags)
    for (const ipv6Disabled of flags)
      for (const quicBlocked of flags)
        for (const tcpConcurrent of flags) {
          const values = [fakeIpEnabled, ipv6Disabled, quicBlocked, tcpConcurrent];
          const state = describeRuntimeGuards({ connected: true, direct: false, fakeIpEnabled, ipv6Disabled, quicBlocked, tcpConcurrent });
          assert.equal(state.level, values.includes(false) ? "warn" : values.includes(null) ? "unknown" : "ok");
          assert.equal(state.missing.length, values.filter((v) => v === false).length);
        }
});
