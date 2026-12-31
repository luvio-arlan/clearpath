import assert from "node:assert/strict";
import { it } from "node:test";
import { CONFIG_LIMITS, configLimitError } from "./configLimits.ts";
import { DEFAULT_CUSTOM_CONFIG } from "./subscription.ts";

it("counts UTF-8 bytes and rejects the entire document before a multibyte character can be cut", () => {
  const cfg = { ...DEFAULT_CUSTOM_CONFIG, extraYaml: `${"#".repeat(CONFIG_LIMITS.extraYamlBytes - 3)}澄` };
  assert.equal(configLimitError(cfg), null);
  assert.match(configLimitError({ ...cfg, extraYaml: `${cfg.extraYaml}径` }) ?? "", /YAML.*32771/);
});

it("checks both resolver lists, individual overrides, routing tables and chains at the boundary", () => {
  for (const [key, max] of Object.entries({
    customRules: CONFIG_LIMITS.customRules,
    directDns: CONFIG_LIMITS.dnsServers,
    proxyDns: CONFIG_LIMITS.dnsServers,
    bypass: CONFIG_LIMITS.bypass,
    fakeIpFilter: CONFIG_LIMITS.fakeIpFilter,
    chains: CONFIG_LIMITS.chains,
  })) {
    const rows = Array(max).fill({ dns: [] });
    assert.equal(configLimitError({ ...DEFAULT_CUSTOM_CONFIG, [key]: rows }), null);
    assert.ok(configLimitError({ ...DEFAULT_CUSTOM_CONFIG, [key]: [...rows, {}] }));
  }
  const domain = { kind: "domain" as const, value: "demo.invalid", dns: Array(CONFIG_LIMITS.entryDns).fill("system"), enabled: true, note: "" };
  assert.equal(configLimitError({ ...DEFAULT_CUSTOM_CONFIG, bypass: [domain] }), null);
  domain.dns.push("system");
  assert.match(configLimitError({ ...DEFAULT_CUSTOM_CONFIG, bypass: [domain] }) ?? "", /DNS/);
});
