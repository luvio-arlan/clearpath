import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_GLASS_TRANSPARENCY,
  MAX_GLASS_TRANSPARENCY,
  describeGlassTier,
  glassTransparencyToFactor,
  normalizeGlassTransparency,
  normalizeTheme,
} from "./theme.ts";

test("normalizeGlassTransparency clamps bounds and falls back on invalid inputs", () => {
  assert.equal(normalizeGlassTransparency(undefined), DEFAULT_GLASS_TRANSPARENCY);
  assert.equal(normalizeGlassTransparency(null), DEFAULT_GLASS_TRANSPARENCY);
  assert.equal(normalizeGlassTransparency(NaN), DEFAULT_GLASS_TRANSPARENCY);
  assert.equal(normalizeGlassTransparency(-12), 0);
  assert.equal(normalizeGlassTransparency(0), 0);
  assert.equal(normalizeGlassTransparency(49.6), 50);
  assert.equal(normalizeGlassTransparency(100), MAX_GLASS_TRANSPARENCY);
  assert.equal(normalizeGlassTransparency("72"), 72);
});

test("glassTransparencyToFactor and tier labels span solid to crystal clear", () => {
  assert.equal(glassTransparencyToFactor(0), 0);
  assert.equal(glassTransparencyToFactor(MAX_GLASS_TRANSPARENCY), 1);
  assert.equal(describeGlassTier(0), "实体磨砂");
  assert.equal(describeGlassTier(30), "柔和雾面");
  assert.equal(describeGlassTier(52), "液态均衡");
  assert.equal(describeGlassTier(80), "晶莹通透");
  assert.equal(normalizeTheme("obsidian"), "obsidian");
  assert.equal(normalizeTheme("unknown"), "titanium");
});
