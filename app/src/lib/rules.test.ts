import test from "node:test";
import assert from "node:assert/strict";
import { buildRule, filterRules, fromLive, parseRuleLine, parseYamlGroupNames, parseYamlRules, ruleTypeLabel, targetTone } from "./rules.ts";

test("buildRule normalizes payloads and appends no-resolve for IP rules", () => {
  assert.equal(buildRule("DOMAIN-SUFFIX", "https://OpenAI.com/chat", "PROXY"), "DOMAIN-SUFFIX,openai.com,PROXY");
  assert.equal(buildRule("GEOIP", "jp", "DIRECT"), "GEOIP,JP,DIRECT,no-resolve");
  assert.equal(buildRule("IP-CIDR", "10.8.0.0/16", "DIRECT"), "IP-CIDR,10.8.0.0/16,DIRECT,no-resolve");
  assert.equal(buildRule("IP-CIDR", "10.8.0.0", "DIRECT"), null);
  assert.equal(buildRule("DST-PORT", "22", "DIRECT"), "DST-PORT,22,DIRECT");
  assert.equal(buildRule("DST-PORT", "ssh", "DIRECT"), null);
  assert.equal(buildRule("DOMAIN", "a,b", "DIRECT"), null);
  assert.equal(buildRule("UNKNOWN", "x", "DIRECT"), null);
  assert.equal(buildRule("DOMAIN", "", "DIRECT"), null);
});

test("parseRuleLine handles MATCH, logic rules and comments", () => {
  assert.deepEqual(parseRuleLine("MATCH,节点选择"), { type: "MATCH", payload: "", target: "节点选择", raw: "MATCH,节点选择" });
  const logic = parseRuleLine("AND,((NETWORK,UDP),(DST-PORT,443)),REJECT");
  assert.equal(logic?.type, "AND");
  assert.equal(logic?.target, "REJECT");
  assert.equal(parseRuleLine("# note"), null);
  assert.equal(ruleTypeLabel("MATCH"), "兜底");
  assert.equal(ruleTypeLabel("GEOIP"), "国家 IP");
  assert.equal(fromLive({ ruleType: "DomainSuffix", payload: "cn", proxy: "DIRECT" }).type, "DOMAIN-SUFFIX");
});

test("target tone and filtering", () => {
  assert.equal(targetTone("DIRECT"), "direct");
  assert.equal(targetTone("🎯 全球直连"), "direct");
  assert.equal(targetTone("REJECT"), "reject");
  assert.equal(targetTone("🚀 节点选择"), "proxy");
  const rules = [parseRuleLine("GEOIP,CN,DIRECT,no-resolve"), parseRuleLine("DOMAIN-SUFFIX,openai.com,AI")].filter((r) => r !== null);
  assert.equal(filterRules(rules, "openai").length, 1);
  assert.equal(filterRules(rules, "国家").length, 1);
  assert.equal(filterRules(rules, "").length, 2);
});

test("composed YAML rules and group names are extracted", () => {
  const yaml = [
    "mode: rule",
    "proxy-groups:",
    '  - name: "🚀 节点选择"',
    "    type: select",
    "  - { name: Auto, type: url-test }",
    "  - name: GLOBAL",
    "rules:",
    '  - "DOMAIN-SUFFIX,cn,DIRECT"',
    "  - GEOIP,CN,DIRECT,no-resolve",
    '  - "MATCH,🚀 节点选择"',
    "dns:",
    "  - not-a-rule",
  ].join("\n");
  assert.deepEqual(parseYamlGroupNames(yaml), ["🚀 节点选择", "Auto"]);
  const rules = parseYamlRules(yaml);
  assert.equal(rules.length, 3);
  assert.equal(rules[2].type, "MATCH");
  assert.equal(rules[2].target, "🚀 节点选择");
});
