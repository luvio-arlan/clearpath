import test from "node:test";
import assert from "node:assert/strict";
import { applyConfigPreset, detectConfigPreset, summarizeExpertOverrides } from "./configPresets.ts";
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

  const lan = applyConfigPreset(compat, "lan");
  assert.equal(detectConfigPreset(lan), "lan");
  assert.equal(lan.allowLan, true);
  assert.equal(lan.blockQuic, true);

  assert.equal(detectConfigPreset({ ...clean, ipv6: true }), "custom");
  assert.equal(summarizeExpertOverrides(clean), "端口 :7899 · 1 条规则 · 附加 YAML");
});
