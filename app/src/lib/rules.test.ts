import test from "node:test";
import { present } from "./testUtil.ts";
import assert from "node:assert/strict";
import {
  buildRule,
  filterRules,
  fromLive,
  hasQuickRule,
  locateTracedRule,
  matchHost,
  normalizeHost,
  parseRuleLine,
  indexedCustomRules,
  parseYamlGroupNames,
  parseYamlRules,
  QUICK_RULES,
  ruleTypeLabel,
  targetLabel,
  targetTone,
  toggleQuickRule,
} from "./rules.ts";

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
  assert.equal(targetTone("DIRECT-V4"), "direct");
  assert.equal(
    targetLabel("DIRECT-V4", (s) => s),
    "直连",
  );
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
  assert.equal(rules[2]?.type, "MATCH");
  assert.equal(rules[2]?.target, "🚀 节点选择");
});

test("serde_yaml style unindented sequences are parsed", () => {
  const yaml = [
    "proxy-groups:",
    "- name: 节点选择",
    "  type: select",
    "- name: GLOBAL",
    "rules:",
    "- DOMAIN-SUFFIX,cn,DIRECT",
    "- MATCH,节点选择",
    "dns:",
    "  enable: true",
  ].join("\n");
  assert.deepEqual(parseYamlGroupNames(yaml), ["节点选择"]);
  assert.deepEqual(
    parseYamlRules(yaml).map((r) => r.type),
    ["DOMAIN-SUFFIX", "MATCH"],
  );
});

test("quick rules toggle by type and payload regardless of target", () => {
  const netflix = present(QUICK_RULES.find((q) => q.id === "netflix"));
  const added = toggleQuickRule(["DOMAIN,a.com,DIRECT"], netflix, "节点选择");
  assert.deepEqual(added, ["GEOSITE,netflix,节点选择", "DOMAIN,a.com,DIRECT"]);
  assert.ok(hasQuickRule(["geosite,Netflix,Other"], netflix));
  assert.deepEqual(toggleQuickRule(["GEOSITE,netflix,Other", "DOMAIN,a.com,DIRECT"], netflix, "节点选择"), ["DOMAIN,a.com,DIRECT"]);
});

test("matchHost walks rules top-down and flags unknowable sets before the hit", () => {
  const rules = ["DOMAIN-KEYWORD,google,P", "AND,((NETWORK,UDP),(DST-PORT,443)),REJECT", "GEOSITE,cn,DIRECT", "DOMAIN-SUFFIX,openai.com,AI", "MATCH,Final"].map(
    (l) => present(parseRuleLine(l)),
  );
  assert.equal(normalizeHost("https://Chat.OpenAI.com/c/1"), "chat.openai.com");
  assert.equal(normalizeHost("openai"), null);
  const v = present(matchHost(rules, "chat.openai.com"));
  assert.equal(v.hit?.index, 3);
  assert.equal(v.maybe?.rule.type, "GEOSITE");
  assert.equal(present(matchHost(rules, "www.google.com")).hit?.index, 0);
  assert.equal(present(matchHost(rules, "example.org")).hit?.rule.type, "MATCH");
  assert.equal(present(matchHost([], "example.org")).hit, null);
});

test("locateTracedRule maps the kernel's matched rule back to its row", () => {
  const rules = [
    fromLive({ ruleType: "GeoSite", payload: "cn", proxy: "DIRECT" }),
    fromLive({ ruleType: "DomainSuffix", payload: "Example.com", proxy: "AI" }),
    fromLive({ ruleType: "DomainSuffix", payload: "example.com", proxy: "Proxy" }),
    fromLive({ ruleType: "Match", payload: "", proxy: "Proxy" }),
  ];
  assert.equal(locateTracedRule(rules, "GeoSite", "cn", "DIRECT"), 0);
  assert.equal(locateTracedRule(rules, "DomainSuffix", "example.com", "Proxy"), 2);
  assert.equal(locateTracedRule(rules, "DomainSuffix", "example.com", "Other"), 1);
  assert.equal(locateTracedRule(rules, "Match", "", "Proxy"), 3);
  assert.equal(locateTracedRule(rules, "", "", undefined), -1);
});

test("deleting one duplicate rule preserves comments and the other occurrence", () => {
  const rule = "DOMAIN,app.example,DIRECT";
  const source = ["# keep", rule, "", "MATCH,REJECT", rule];
  const rows = indexedCustomRules(source);
  assert.deepEqual(
    rows.map((r) => r.index),
    [1, 3, 4],
  );
  assert.deepEqual(
    source.filter((_, i) => i !== rows[2]?.index),
    ["# keep", rule, "", "MATCH,REJECT"],
  );
});
