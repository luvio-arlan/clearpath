import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

test("liquid glass surfaces keep noticeable translucency range across both themes", () => {
  const css = readFileSync(new URL("../styles/liquid-glass.css", import.meta.url), "utf8");
  for (const theme of ["obsidian", "titanium"]) {
    const start = css.indexOf(`[data-theme="${theme}"] {`);
    assert.ok(start >= 0, `missing theme block ${theme}`);
    const body = css.slice(start, css.indexOf("}", start));
    for (const [token, minSpan, maxClearAlpha] of [
      ["--win-tint", 0.35, 0.55],
      ["--rail-bg", 0.25, 0.5],
      ["--platter", 0.25, 0.6],
      ["--hud-tint", 0.35, 0.5],
    ] as const) {
      const m = body.match(new RegExp(`${token}:\\s*rgb\\([^/]+/\\s*calc\\(([\\d.]+)\\s*-\\s*var\\(--glass-t\\)\\s*\\*\\s*([\\d.]+)\\)\\)`));
      assert.ok(m, `${theme} ${token} must bind alpha to var(--glass-t)`);
      const base = Number(m[1]);
      const span = Number(m[2]);
      assert.ok(span >= minSpan, `${theme} ${token} span ${span} < ${minSpan}`);
      assert.ok(base - span <= maxClearAlpha, `${theme} ${token} clear alpha ${(base - span).toFixed(2)} > ${maxClearAlpha}`);
    }
  }
});

test("macOS traffic lights stay clear above the floating sidebar brand icon", () => {
  const conf = JSON.parse(readFileSync(new URL("../../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  const main = conf.app.windows.find((w: { label: string }) => w.label === "main");
  const ws = readFileSync(new URL("../styles/workspace.css", import.meta.url), "utf8");
  const brandPt = Number(ws.match(/--rail-brand-pt:\s*(\d+)px/)?.[1]);
  const railMarginTop = Number(ws.match(/\.cockpit-rail\s*\{[\s\S]*?margin:\s*(\d+)px/)?.[1]);
  const railW = Number(ws.match(/\.cockpit-rail\s*\{[\s\S]*?--rail-w:\s*(\d+)px/)?.[1]);
  // tao places close button bottom at y/2 + 14 (measured 19..33px for y=28 on macOS 27).
  const trafficBottom = main.trafficLightPosition.y / 2 + 19;
  assert.ok(railMarginTop + brandPt - trafficBottom >= 16, `brand icon too close to traffic lights (${railMarginTop + brandPt} vs ${trafficBottom})`);
  assert.ok(railW >= 240, `sidebar width ${railW}px is too cramped`);
});

test("default focus-visible outline stays in @layer base so .ui-field and utilities do not double-ring", () => {
  const ws = readFileSync(new URL("../styles/workspace.css", import.meta.url), "utf8");
  const lg = readFileSync(new URL("../styles/liquid-glass.css", import.meta.url), "utf8");
  assert.match(ws, /@layer\s+base\s*\{[\s\S]*?:where\([^)]*input[^)]*\):focus-visible\s*\{[\s\S]*?outline:\s*2px\s+solid\s+var\(--sys-focus\)/);
  assert.match(lg, /\.ui-field\s+:where\(input,\s*textarea\):focus-visible\s*\{\s*outline:\s*none;\s*\}/);
  assert.match(lg, /\.ui-select\[data-open\]\[data-placement="right"\]\s+\.ui-select-chevron\s*\{\s*transform:\s*rotate\(-90deg\);\s*\}/);
  assert.match(ws, /\.rail-group\s*>\s*h2,\s*\.rail-group-head\s*\{/);
});
