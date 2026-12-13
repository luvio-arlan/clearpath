import { describe, it } from "node:test";
import { present } from "./testUtil.ts";
import assert from "node:assert/strict";
import {
  applyQuotaOverridePreview,
  buildPreviewSubscriptions,
  dateInputToExpireTs,
  expireTsToDateInput,
  filterProxyNodes,
  fixGeoipNoResolve,
  formatAutoRefresh,
  formatGbInput,
  formatSubscriptionFormat,
  parseGbInput,
  parseMultilineText,
  QUOTA_GIB,
  resolveQuotaOverride,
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
    const res = fixGeoipNoResolve(["GEOIP,CN,DIRECT", "GEOIP,PRIVATE,DIRECT,no-resolve", "DOMAIN-SUFFIX,github.com,PROXY", "# GEOIP,US,DIRECT"]);
    assert.equal(res.fixedCount, 1);
    assert.deepEqual(res.rules, ["GEOIP,CN,DIRECT,no-resolve", "GEOIP,PRIVATE,DIRECT,no-resolve", "DOMAIN-SUFFIX,github.com,PROXY", "# GEOIP,US,DIRECT"]);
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
      now,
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

  it("validates GB and date inputs for quota calibration", () => {
    assert.equal(parseGbInput("", "已用流量", { allowZero: true }), null);
    assert.equal(parseGbInput("0", "已用流量", { allowZero: true }), 0);
    assert.equal(parseGbInput("11.39", "已用流量", { allowZero: true }), Math.round(11.39 * QUOTA_GIB));
    assert.equal(formatGbInput(Math.round(11.39 * QUOTA_GIB)), "11.39");
    assert.equal(formatGbInput(500 * QUOTA_GIB), "500");
    assert.throws(() => parseGbInput("0", "总流量配额"));
    assert.throws(() => parseGbInput("-1", "已用流量", { allowZero: true }));
    assert.throws(() => parseGbInput("abc", "已用流量", { allowZero: true }));

    const ts = dateInputToExpireTs("2027-01-12");
    assert.ok(ts && ts > 0);
    assert.equal(expireTsToDateInput(ts), "2027-01-12");
    assert.equal(dateInputToExpireTs(""), null);
    assert.throws(() => dateInputToExpireTs("2027-02-30"));
  });

  it("mirrors Rust anchor-delta calibration and cycle reset semantics", () => {
    const raw = { upload: QUOTA_GIB, download: 3 * QUOTA_GIB, total: 500 * QUOTA_GIB, expire: null };
    const expire = present(dateInputToExpireTs("2027-01-12"));
    const ov = resolveQuotaOverride(null, raw, {
      profileId: "p1",
      multiplier: 2,
      totalBytes: null,
      expire,
      calibratedUsedBytes: Math.round(11.39 * QUOTA_GIB),
      recalibrate: true,
    });
    assert.ok(ov);
    assert.equal(ov.calibratedRawBaseline, 4 * QUOTA_GIB);

    // Updating only expiry preserves original baseline when recalibrate is false
    const ov2 = resolveQuotaOverride(
      ov,
      { ...raw, download: 5 * QUOTA_GIB },
      {
        profileId: "p1",
        multiplier: 2,
        totalBytes: null,
        expire: expire + 86_400,
        calibratedUsedBytes: null,
        recalibrate: false,
      },
    );
    assert.equal(ov2?.calibratedRawBaseline, 4 * QUOTA_GIB);

    // +2 GiB raw growth => +4 GiB effective under 2x
    const grown = applyQuotaOverridePreview({ ...raw, download: 5 * QUOTA_GIB }, ov);
    assert.equal((grown?.upload ?? 0) + (grown?.download ?? 0), Math.round(11.39 * QUOTA_GIB) + 4 * QUOTA_GIB);

    // Upstream counter reset below baseline falls back to raw * 2
    const reset = applyQuotaOverridePreview({ upload: 0, download: QUOTA_GIB, total: 500 * QUOTA_GIB, expire: null }, ov);
    assert.equal((reset?.upload ?? 0) + (reset?.download ?? 0), 2 * QUOTA_GIB);

    // Resetting all fields yields null override
    assert.equal(
      resolveQuotaOverride(ov, raw, {
        profileId: "p1",
        multiplier: 1,
        totalBytes: null,
        expire: null,
        calibratedUsedBytes: null,
        recalibrate: true,
      }),
      null,
    );
  });
});
