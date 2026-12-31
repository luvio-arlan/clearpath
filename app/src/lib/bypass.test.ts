import { describe, it } from "node:test";
import { present } from "./testUtil.ts";
import assert from "node:assert/strict";
import {
  canonicalCidr,
  mergeBypass,
  mergeFakeIpFilter,
  parseBypassInput,
  parseBypassLine,
  parseEntryDns,
  parseFakeIpInput,
  sharedEntryHost,
  entryHosts,
  suggestChains,
  suggestCrossChains,
  RELAY_POOL,
} from "./bypass.ts";

const kv = (text: string) => {
  const r = parseBypassLine(text);
  return r?.entry ? `${r.entry.kind}:${r.entry.value}` : `err:${r?.error}`;
};

describe("bypass input parser", () => {
  it("extracts host from pasted URLs and suggests the parent zone", () => {
    const r = parseBypassLine("https://user@OA.Corp.com:8443/login?x=1");
    assert.equal(r?.entry?.value, "oa.corp.com");
    assert.equal(r?.entry?.kind, "domain");
    assert.equal(r?.suggestion?.value, "corp.com");
    assert.equal(r?.suggestion?.kind, "suffix");
  });

  it("classifies wildcards, CIDRs, bare IPs, IPv6, keywords and Clash rule lines", () => {
    assert.equal(kv("*.corp.local"), "suffix:corp.local");
    assert.equal(kv(".corp.local"), "suffix:corp.local");
    assert.equal(kv("10.8.3.7/16"), "cidr:10.8.0.0/16");
    assert.equal(kv("192.168.1.10"), "cidr:192.168.1.10/32");
    assert.equal(kv("2001:db8::1/32"), "cidr:2001:db8::/32");
    assert.equal(kv("http://[fe80::1]:8080/"), "cidr:fe80::1/128");
    assert.equal(kv("jira"), "domain:jira");
    assert.equal(kv("DOMAIN-KEYWORD,jira"), "keyword:jira");
    assert.equal(kv("DOMAIN-SUFFIX,Corp.com,DIRECT"), "suffix:corp.com");
    assert.equal(kv("IP-CIDR,172.16.5.0/12,DIRECT,no-resolve"), "cidr:172.16.0.0/12");
  });

  it("rejects malformed input without throwing", () => {
    assert.match(kv("10.0.0.0/33"), /^err:/);
    assert.match(kv("300.1.1.1"), /^err:/);
    assert.match(kv("例子.中国"), /Punycode/);
    assert.match(kv("a b"), /^err:/);
    assert.equal(canonicalCidr("1.2.3.4/x"), null);
  });

  it("splits multi-line and comma separated pastes, skipping comments", () => {
    const res = parseBypassInput("# 公司\noa.corp.com，10.0.0.0/8\n\n*.lan");
    assert.deepEqual(
      res.map((r) => r.entry?.value),
      ["oa.corp.com", "10.0.0.0/8", "lan"],
    );
  });

  it("merges without duplicates", () => {
    const a = parseBypassInput("corp.com\n10.0.0.0/8").map((r) => present(r.entry));
    const b = parseBypassInput("10.0.0.0/8\nx.com\nx.com").map((r) => present(r.entry));
    assert.deepEqual(
      mergeBypass(a, b).map((e) => e.value),
      ["corp.com", "10.0.0.0/8", "x.com"],
    );
  });

  it("classifies Fake-IP whitelist domains/wildcards and routes company IP/CIDRs to TUN bypass", () => {
    const parsed = parseFakeIpInput("*.Corp.COM, +.internal.net\nGEOSITE:cn\n10.20.0.0/16\n172.16.8.9\nDOMAIN-SUFFIX,oa.company.com,DIRECT");
    assert.deepEqual(
      parsed.flatMap((r) => (r.filter ? [r.filter] : [])),
      ["*.corp.com", "+.internal.net", "geosite:cn", "+.oa.company.com"],
    );
    assert.deepEqual(
      parsed.flatMap((r) => (r.cidrBypass ? [r.cidrBypass.value] : [])),
      ["10.20.0.0/16", "172.16.8.9/32"],
    );
    assert.deepEqual(mergeFakeIpFilter(["*.corp.com"], ["*.CORP.com", "+.internal.net"]), ["*.corp.com", "+.internal.net"]);
  });
});

describe("relay → landing chain suggestion", () => {
  it("pairs a two-node relay/landing subscription even when only one is labelled", () => {
    assert.deepEqual(suggestChains([{ name: "HK 中转" }, { name: "US-LA 01" }]), [{ relay: "HK 中转", landing: "US-LA 01", enabled: true }]);
    assert.deepEqual(suggestChains([{ name: "SJC" }, { name: "美西落地" }]), [{ relay: "SJC", landing: "美西落地", enabled: true }]);
  });

  it("fans out one relay to all landings and stays silent when ambiguous", () => {
    const nodes = [{ name: "广港线路" }, { name: "美国落地" }, { name: "日本落地" }, { name: "SG" }];
    assert.equal(suggestChains(nodes).length, 2);
    assert.deepEqual(suggestChains([{ name: "A 中转" }, { name: "B 中转" }, { name: "C 落地" }]), []);
    assert.deepEqual(suggestChains([{ name: "A" }, { name: "B" }]), []);
  });

  it("flags relay and landing that enter through the same server as a loop", () => {
    const nodes = [
      { name: "A 直出", server: "A.example.com" },
      { name: "A→B 落地", server: "a.example.com." },
      { name: "B 落地", server: "198.51.100.9" },
    ];
    assert.equal(sharedEntryHost("A→B 落地", "A 直出", entryHosts(nodes)), "a.example.com");
    assert.equal(sharedEntryHost("A 直出", "B 落地", entryHosts(nodes)), null);
    assert.equal(sharedEntryHost("A 直出", "gone", entryHosts(nodes)), null);
    assert.deepEqual(
      suggestChains([
        { name: "A 中转", server: "1.1.1.1" },
        { name: "B 落地", server: "1.1.1.1" },
      ]),
      [],
    );
  });
});

describe("cross-subscription static IP landing", () => {
  it("chains small static-IP subscriptions behind the airport relay pool", () => {
    const airport = { nodes: ["HK1", "HK2", "JP1", "SG1", "US1"].map((name) => ({ name })) };
    const staticIp = { nodes: [{ name: "198.51.100.8:1080" }] };
    assert.deepEqual(suggestCrossChains([airport, staticIp]), [{ relay: RELAY_POOL, landing: "198.51.100.8:1080", enabled: true }]);
    assert.deepEqual(suggestCrossChains([staticIp]), []);
    assert.deepEqual(suggestCrossChains([airport, { nodes: [{ name: "HK 中转" }, { name: "US 落地" }] }]), []);
  });
});

describe("manual DNS overrides", () => {
  it("allows cancellation without fabricating a resolver", () => {
    assert.deepEqual(parseEntryDns(" ,　"), { dns: [], error: null });
  });

  it("checks the whole list including IPv6, English and Chinese separators", () => {
    const dns = ["192.0.2.1:53", "2001:db8::1", "[2001:db8::1]:53", "https://dns.invalid/query"];
    assert.deepEqual(parseEntryDns(dns.join("， ")), { dns, error: null });
    assert.equal(parseEntryDns("system tls://dns.invalid rcode://refused ::ffff:192.0.2.1").error, null);
    assert.match(parseEntryDns("system ".repeat(5)).error ?? "", /4/);
    for (const item of ["oops", "system,bad", "some://", "udp://", "http://dns.invalid", "192.0.2.1:65536", "192.0.02.1", "[2001:db8::1", "1:2:3:4::5:6:7:8"]) {
      assert.ok(parseEntryDns(item).error);
    }
  });
});
