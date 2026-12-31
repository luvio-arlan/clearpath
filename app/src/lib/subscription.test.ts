import { describe, it } from "node:test";
import { buildPreviewSubscriptions } from "./previewProfiles.ts";
import { present } from "./testUtil.ts";
import assert from "node:assert/strict";
import {
  applyQuotaOverridePreview,
  billingModeTag,
  configSaveQueue,
  DEFAULT_CUSTOM_CONFIG,
  rebaseConfigDraft,
  parseMixedPort,
  dateInputToExpireTs,
  expireTsToDateInput,
  filterProxyNodes,
  fixGeoipNoResolve,
  formatAutoRefresh,
  formatGbInput,
  formatSubscriptionFormat,
  learnRatioMilli,
  parseGbInput,
  parseMultilineText,
  QUOTA_GB,
  resolveQuotaOverride,
  summarizeUserInfo,
  toggleVisibleNodes,
} from "./subscription.ts";

describe("subscription helpers", () => {
  it("selects and deselects only visible unmonitored nodes without losing other selections", () => {
    const nodes = present(buildPreviewSubscriptions()[0]).nodes.slice(0, 3);
    const visible = filterProxyNodes(nodes, "", "trojan");
    const original = new Set([2]);
    const added = toggleVisibleNodes(original, visible);
    assert.deepEqual(added, new Set([1, 2]));
    assert.deepEqual(original, new Set([2]));
    assert.deepEqual(toggleVisibleNodes(added, visible), new Set([2]));
    assert.deepEqual(toggleVisibleNodes(added, []), added);
    assert.deepEqual(toggleVisibleNodes(original, nodes), new Set([1, 2]));
  });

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
    const nodes = buildPreviewSubscriptions()[0]?.nodes ?? [];
    assert.equal(filterProxyNodes(nodes, "tokyo", "all").length, 1);
    assert.equal(filterProxyNodes(nodes, "", "hysteria2").length, 1);
    assert.equal(filterProxyNodes(nodes, "203.0.113.88", "vless").length, 1);
    assert.equal(filterProxyNodes(nodes, "tokyo", "vless").length, 0);
    assert.deepEqual(parseMultilineText(" a \n\n b \r\n"), ["a", "b"]);
  });

  it("validates GB and date inputs for quota calibration", () => {
    assert.equal(parseGbInput("", "已用流量", { allowZero: true }), null);
    assert.equal(parseGbInput("0", "已用流量", { allowZero: true }), 0);
    assert.equal(parseGbInput("11.39", "已用流量", { allowZero: true }), Math.round(11.39 * QUOTA_GB));
    assert.equal(formatGbInput(Math.round(11.39 * QUOTA_GB)), "11.39");
    assert.equal(formatGbInput(500 * QUOTA_GB), "500");
    for (const value of ["0x10", "1e3", "0.0000000001"]) assert.throws(() => parseGbInput(value, "总配额"));
    assert.equal(parseGbInput(".5", "总配额"), QUOTA_GB / 2);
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
    const raw = { upload: QUOTA_GB, download: 3 * QUOTA_GB, total: 500 * QUOTA_GB, expire: null };
    const expire = present(dateInputToExpireTs("2027-01-12"));
    const ov = resolveQuotaOverride(null, raw, {
      profileId: "p1",
      multiplier: 2,
      totalBytes: null,
      expire,
      calibratedUsedBytes: Math.round(11.39 * QUOTA_GB),
      recalibrate: true,
    });
    assert.ok(ov);
    assert.equal(ov.calibratedRawBaseline, 4 * QUOTA_GB);

    // Updating only expiry preserves original baseline when recalibrate is false
    const ov2 = resolveQuotaOverride(
      ov,
      { ...raw, download: 5 * QUOTA_GB },
      {
        profileId: "p1",
        multiplier: 2,
        totalBytes: null,
        expire: expire + 86_400,
        calibratedUsedBytes: null,
        recalibrate: false,
      },
    );
    assert.equal(ov2?.calibratedRawBaseline, 4 * QUOTA_GB);

    // +2 GiB raw growth => +4 GiB effective under 2x
    const grown = applyQuotaOverridePreview({ ...raw, download: 5 * QUOTA_GB }, ov);
    assert.equal((grown?.upload ?? 0) + (grown?.download ?? 0), Math.round(11.39 * QUOTA_GB) + 4 * QUOTA_GB);

    // Upstream counter reset below baseline falls back to raw * 2
    const reset = applyQuotaOverridePreview({ upload: 0, download: QUOTA_GB, total: 500 * QUOTA_GB, expire: null }, ov);
    assert.equal((reset?.upload ?? 0) + (reset?.download ?? 0), 2 * QUOTA_GB);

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

describe("auto billing ratio", () => {
  const GB = QUOTA_GB;
  const req = (calibratedUsedBytes: number | null) => ({
    profileId: "p1",
    multiplier: 2 as const,
    totalBytes: 500 * GB,
    expire: null,
    calibratedUsedBytes,
    recalibrate: calibratedUsedBytes != null,
    autoRatio: true,
  });

  it("estimates 2x before learning, then learns the panel/raw ratio on the second calibration", () => {
    const first = resolveQuotaOverride(null, { upload: 0, download: 9 * GB, total: 0, expire: null }, req(20 * GB));
    assert.ok(first);
    assert.equal(first.learnedRatioMilli, null);
    assert.equal(billingModeTag(first), "自动");
    const before = applyQuotaOverridePreview({ upload: 0, download: 10 * GB, total: 0, expire: null }, first);
    assert.equal((before?.upload ?? 0) + (before?.download ?? 0), 22 * GB);

    const raw = { upload: 0, download: 21 * GB, total: 0, expire: null };
    const second = resolveQuotaOverride(first, raw, req(47_120_000_000));
    assert.equal(second?.learnedRatioMilli, 2260);
    assert.equal(billingModeTag(second), "自动 2.26×");
    const after = applyQuotaOverridePreview({ upload: 0, download: 22 * GB, total: 0, expire: null }, second);
    assert.equal((after?.upload ?? 0) + (after?.download ?? 0), 47_120_000_000 + 2_260_000_000);

    // 只改到期日不重新学习，切回固定倍率则丢弃系数
    assert.equal(resolveQuotaOverride(second, raw, req(null))?.learnedRatioMilli, 2260);
    assert.equal(resolveQuotaOverride(second, raw, { ...req(null), autoRatio: false })?.learnedRatioMilli, null);
  });

  it("rejects small samples, panel regressions and implausible ratios like Rust", () => {
    const prev = { multiplier: 2 as const, calibratedUsedBytes: 20 * GB, calibratedRawBaseline: 9 * GB, autoRatio: true };
    assert.equal(learnRatioMilli(prev, 9.5 * GB, 22 * GB), null);
    assert.equal(learnRatioMilli(prev, 21 * GB, 19 * GB), null);
    assert.equal(learnRatioMilli(prev, 21 * GB, 90 * GB), null);
    assert.equal(learnRatioMilli(null, 21 * GB, 30 * GB), null);
  });
});

describe("config drafts", () => {
  const base = DEFAULT_CUSTOM_CONFIG;
  it("preserves edits made while the backend normalizes and merges other fields", () => {
    const saved = { ...base, tcpConcurrent: !base.tcpConcurrent, customRules: ["MATCH,DIRECT"] };
    const typing = { ...base, extraYaml: "mode: rule", customRules: [...base.customRules] };
    assert.deepEqual(rebaseConfigDraft(base, typing, saved), { ...saved, extraYaml: typing.extraYaml });
  });

  it("rolls back a failed live switch without discarding text edited during the request", () => {
    const pending = { ...base, blockQuic: !base.blockQuic };
    const editor = { ...pending, extraYaml: "# draft" };
    assert.deepEqual(rebaseConfigDraft(pending, editor, base), { ...base, extraYaml: editor.extraYaml });
  });

  it("serializes a fast toggle back to its original value and keeps an unrelated external edit", async () => {
    const first = { ...base, blockQuic: !base.blockQuic };
    const saved = { ...first, mixedPort: 9001 };
    const received: number[] = [];
    let finish: (value: typeof base) => void = () => {};
    const pending = new Promise<typeof base>((resolve) => {
      finish = resolve;
    });
    const save = configSaveQueue(async (draft, expected) => {
      received.push(expected.mixedPort);
      if (received.length === 1) return pending;
      assert.deepEqual(expected, saved);
      return draft;
    });
    const a = save(first, base);
    const b = save(base, base);
    await Promise.resolve();
    assert.deepEqual(received, [base.mixedPort]);
    finish(saved);
    assert.equal(await a, saved);
    assert.deepEqual(await b, { ...base, mixedPort: 9001 });
    assert.deepEqual(received, [base.mixedPort, 9001]);
  });

  it("stops dependent writes on a failed save and allows an explicit retry", async () => {
    let calls = 0;
    const save = configSaveQueue(async (draft) => {
      if (++calls === 1) throw new Error("save failed");
      return draft;
    });
    const results = await Promise.allSettled([save(base, base), save(base, base)]);
    assert.deepEqual(
      results.map((r) => r.status),
      ["rejected", "rejected"],
    );
    assert.equal(calls, 1);
    assert.deepEqual(await save(base, base), base);
    assert.equal(calls, 2);
  });

  it("requires a complete decimal port before applying the draft", () => {
    for (const input of ["", "0", "65536", "1.5", "-1", "1e3", " 80"]) assert.equal(parseMixedPort(input), null);
    assert.equal(parseMixedPort("1"), 1);
    assert.equal(parseMixedPort("65535"), 65535);
  });
});
