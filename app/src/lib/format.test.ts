import test from "node:test";
import assert from "node:assert/strict";
import {
  buildNodeSwitchLabelMap,
  daysUntilReset,
  describeRttMethod,
  forecastCycleUsage,
  formatBinaryBytes,
  formatBytes,
  formatCheckedAt,
  formatNodeSwitchLabel,
  relativeAge,
  formatSpeed,
  formatSpeedInline,
  formatUptime,
} from "./format.ts";

test("formatSpeed handles zero, KB/s, MB/s, GB/s, and non-finite inputs", () => {
  assert.deepEqual(formatSpeed(0), { value: "0.0", unit: "KB/s" });
  assert.deepEqual(formatSpeed(Number.NaN), { value: "0.0", unit: "KB/s" });
  assert.deepEqual(formatSpeed(5120), { value: "5.0", unit: "KB/s" });
  assert.deepEqual(formatSpeed(20 * 1024), { value: "20", unit: "KB/s" });
  assert.deepEqual(formatSpeed(2.5 * 1024 * 1024), { value: "2.50", unit: "MB/s" });
  assert.deepEqual(formatSpeed(15 * 1024 * 1024), { value: "15.0", unit: "MB/s" });
  assert.deepEqual(formatSpeed(1.5 * 1024 ** 3), { value: "1.50", unit: "GB/s" });
  assert.equal(formatSpeedInline(20 * 1024), "20 KB/s");
});

test("formatBytes formats across B/KB/MB/GB/TB boundaries", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(-5), "0 B");
  assert.equal(formatBytes(1000), "1.00 KB");
  assert.equal(formatBytes(512_000_000), "512 MB");
  assert.equal(formatBytes(1.25e9), "1.25 GB");
  // 47.12 GB 面板读数必须原样显示，而不是 43.9
  assert.equal(formatBytes(47_120_000_000), "47.1 GB");
  assert.equal(formatBinaryBytes(1.25 * 1024 ** 3), "1.25 GB");
});

test("formatUptime formats minutes, hours, and days", () => {
  assert.equal(formatUptime(0), "--");
  assert.equal(formatUptime(180), "3m");
  assert.equal(formatUptime(3 * 3600 + 12 * 60), "3h 12m");
  assert.equal(formatUptime(2 * 86400 + 5 * 3600), "2d 5h");
});

test("daysUntilReset clamps month length and never returns 0", () => {
  const febNow = new Date(2026, 1, 20, 12, 0, 0);
  assert.equal(daysUntilReset(31, febNow), 8);
  const sameDay = new Date(2026, 5, 25, 1, 0, 0);
  assert.ok(daysUntilReset(25, sameDay) >= 29);
});

test("forecastCycleUsage caps first-day extrapolation and flags overages", () => {
  const now = new Date(2026, 5, 16, 0, 0, 0);
  const halfMonth = forecastCycleUsage(1500, 2000, 1, now);
  assert.equal(halfMonth.pct, 75);
  assert.equal(halfMonth.willExceed, true);
  assert.ok(halfMonth.projectedBytes > 2500);

  const safe = forecastCycleUsage(100, 2000, 1, now);
  assert.equal(safe.willExceed, false);
});

test("formatCheckedAt handles invalid input, today, yesterday, and relative ages", () => {
  const now = new Date(2026, 11, 1, 15, 30, 0);
  assert.equal(formatCheckedAt(null, now), null);
  assert.equal(formatCheckedAt("not-a-date", now), null);

  const justNow = new Date(2026, 11, 1, 15, 29, 40).toISOString();
  const r1 = formatCheckedAt(justNow, now);
  assert.ok(r1);
  assert.equal(r1.label, "今天 15:29");
  assert.equal(r1.relative, "刚刚");

  const yesterday = new Date(2026, 10, 30, 10, 5, 0).toISOString();
  const r2 = formatCheckedAt(yesterday, now);
  assert.ok(r2);
  assert.equal(r2.label, "昨天 10:05");
  assert.equal(r2.relative, "1 天前");
});

test("the preview's clock wakes exactly when its relative time changes", () => {
  assert.deepEqual(relativeAge(Number.NaN), { text: "—", next: null });
  assert.deepEqual(relativeAge(-10_000), { text: "刚刚", next: 70_000 });
  assert.deepEqual(relativeAge(59_999), { text: "刚刚", next: 1 });
  assert.deepEqual(relativeAge(60_000), { text: "1 分钟前", next: 60_000 });
  assert.deepEqual(relativeAge(3_599_999), { text: "59 分钟前", next: 1 });
  assert.deepEqual(relativeAge(3_600_000), { text: "1 小时前", next: 3_600_000 });
  assert.deepEqual(relativeAge(86_399_999), { text: "23 小时前", next: 1 });
  assert.deepEqual(relativeAge(86_400_123), { text: "1 天前", next: 86_399_877 });
});

test("describeRttMethod labels each measurement method and falls back before the first sample", () => {
  assert.equal(describeRttMethod("http-head").label, "HTTP 往返");
  assert.match(describeRttMethod("uplink-tcp").detail, /物理网卡/);
  assert.equal(describeRttMethod(undefined).label, "链路");
});

test("formatNodeSwitchLabel disambiguates duplicate cities via unique ispTag or host", () => {
  const nodes = [
    { city: "San Jose", ispTag: "CN2 GIA", host: "198.51.100.1" },
    { city: "Los Angeles", ispTag: "9929", host: "198.51.100.2" },
    { city: "Los Angeles", ispTag: "CMIN2", host: "198.51.100.3" },
    { city: "Tokyo", ispTag: "BGP", host: "198.51.100.4" },
    { city: "Tokyo", ispTag: "BGP", host: "198.51.100.5" },
  ];
  const counts = buildNodeSwitchLabelMap(nodes);
  assert.deepEqual(
    nodes.slice(0, 4).map((n) => formatNodeSwitchLabel(n, counts)),
    ["San Jose", "Los Angeles · 9929", "Los Angeles · CMIN2", "Tokyo · 198.51.100.4"],
  );
  assert.equal(formatNodeSwitchLabel({ city: " ", ispTag: "CN2", host: "198.51.100.6" }, counts), "198.51.100.6");
});

test("formatSpeed promotes rounded 1024 values to the next unit", () => {
  assert.equal(formatSpeedInline(1023.49 * 1024), "1023 KB/s");
  assert.equal(formatSpeedInline(1023.5 * 1024), "1.00 MB/s");
  assert.equal(formatSpeedInline(1023.5 * 1024 ** 2), "1.00 GB/s");
});

test("daysUntilReset counts calendar days across DST fall-back", () => {
  const previous = process.env["TZ"];
  process.env["TZ"] = "America/New_York";
  try {
    const start = new Date(2026, 10, 1);
    const end = new Date(2026, 10, 2);
    assert.equal(end.getTime() - start.getTime(), 25 * 3600_000);
    assert.equal(daysUntilReset(2, start), 1);
  } finally {
    if (previous === undefined) delete process.env["TZ"];
    else process.env["TZ"] = previous;
  }
});
