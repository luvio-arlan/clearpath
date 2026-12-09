import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildPreviewSubscriptions,
  filterProxyNodes,
  fixGeoipNoResolve,
  formatAutoRefresh,
  formatSubscriptionFormat,
  parseMultilineText,
  summarizeUserInfo,
} from "./subscription.ts";

describe("subscription helpers", () => {
  it("describes the auto-refresh cadence only for remote subscriptions", () => {
    assert.equal(formatAutoRefresh({ hasUrl: false, updateIntervalHours: 6 }), null);
    assert.equal(formatAutoRefresh({ hasUrl: true, updateIntervalHours: null }), "每 1 天自动更新");
    assert.equal(formatAutoRefresh({ hasUrl: true, updateIntervalHours: 12 }), "每 12 小时自动更新");
    assert.equal(formatAutoRefresh({ hasUrl: true, updateIntervalHours: 72 }), "每 3 天自动更新");
  });

  it("formats mainstream subscription formats", () => {
    assert.equal(formatSubscriptionFormat("clash"), "Clash / Mihomo");
    assert.equal(formatSubscriptionFormat("singbox"), "Sing-box JSON");
    assert.equal(formatSubscriptionFormat("uri"), "V2Ray / URI");
    assert.equal(formatSubscriptionFormat("surge"), "Surge");
  });

  it("appends ,no-resolve only to GEOIP rules missing it", () => {
    const res = fixGeoipNoResolve([
      "GEOIP,CN,DIRECT",
      "GEOIP,PRIVATE,DIRECT,no-resolve",
      "DOMAIN-SUFFIX,github.com,PROXY",
      "# GEOIP,US,DIRECT",
    ]);
    assert.equal(res.fixedCount, 1);
    assert.deepEqual(res.rules, [
      "GEOIP,CN,DIRECT,no-resolve",
      "GEOIP,PRIVATE,DIRECT,no-resolve",
      "DOMAIN-SUFFIX,github.com,PROXY",
      "# GEOIP,US,DIRECT",
    ]);
  });

  it("summarizes Subscription-Userinfo traffic and expiry", () => {
    const now = Date.UTC(2026, 5, 1);
    const summary = summarizeUserInfo(
      {
        upload: 250,
        download: 250,
        total: 1000,
        expire: Math.floor((now + 10 * 86_400_000) / 1000),
      },
      now
    );
    assert.ok(summary);
    assert.equal(summary.usedBytes, 500);
    assert.equal(summary.pct, 50);
    assert.equal(summary.expireLabel, "剩余 10 天");
  });

  it("filters proxy nodes by search query and protocol", () => {
    const nodes = buildPreviewSubscriptions()[0].nodes;
    assert.equal(filterProxyNodes(nodes, "tokyo", "all").length, 1);
    assert.equal(filterProxyNodes(nodes, "", "hysteria2").length, 1);
    assert.equal(filterProxyNodes(nodes, "203.0.113.88", "vless").length, 1);
    assert.equal(filterProxyNodes(nodes, "tokyo", "vless").length, 0);
    assert.deepEqual(parseMultilineText(" a \n\n b \r\n"), ["a", "b"]);
  });
});
