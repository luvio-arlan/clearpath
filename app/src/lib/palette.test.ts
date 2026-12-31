import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../styles/palette.css", import.meta.url), "utf8");

function block(selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `missing ${selector}`);
  const body = css.slice(start, css.indexOf("}", start));
  return new Map([...body.matchAll(/--((?:c|sys)-[a-z0-9-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1] ?? "", m[2] ?? ""]));
}

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT_TOKENS = [
  "c-label-0",
  "c-label-1",
  "c-label-2",
  "c-label-3",
  "c-label-4",
  "c-green-300",
  "c-green-400",
  "c-blue-300",
  "c-blue-400",
  "c-orange-300",
  "c-orange-400",
  "c-red-300",
  "c-red-400",
  "c-teal-400",
  "c-indigo-400",
];

test("titanium text tokens keep >= 4.5:1 on white and window tint", () => {
  const light = block('[data-theme="titanium"]');
  for (const token of TEXT_TOKENS) {
    const value = light.get(token);
    assert.ok(value, `titanium missing ${token}`);
    for (const surface of ["#ffffff", "#f2f6f9", "#e8f0f4", "#f3f8fa"]) {
      assert.ok(contrast(value, surface) >= 4.5, `${token} ${value} on ${surface}: ${contrast(value, surface).toFixed(2)}`);
    }
  }
});

test("obsidian text tokens keep >= 4.5:1 on the dark window tint", () => {
  const dark = block('[data-theme="obsidian"]');
  for (const token of TEXT_TOKENS) {
    const value = dark.get(token);
    assert.ok(value, `obsidian missing ${token}`);
    for (const surface of ["#0d1620", "#1e2b38", "#233342", "#0f1a25"]) {
      assert.ok(contrast(value, surface) >= 4.5, `${token} ${value} on ${surface}: ${contrast(value, surface).toFixed(2)}`);
    }
  }
});

test("tray secondary text remains readable over the segmented control and selected route", () => {
  const light = block('[data-theme="titanium"]');
  for (const key of ["c-label-4", "c-label-5"]) {
    const color = light.get(key);
    assert.ok(color);
    for (const surface of ["#dddfee", "#cee5e1"]) {
      assert.ok(contrast(color, surface) >= 4.5, `${key} on ${surface}: ${contrast(color, surface).toFixed(2)}`);
    }
  }
});

test("primary action label has sufficient contrast on both themes", () => {
  for (const theme of ["titanium", "obsidian"]) {
    const palette = block(`[data-theme="${theme}"]`);
    const ink = palette.get("sys-accent-ink");
    const fill = palette.get("sys-accent");
    assert.ok(ink && fill);
    assert.ok(contrast(ink, fill) >= 4.5, theme);
  }
});

test("v11 muted label token stays readable on every surface", () => {
  const surfaces: Record<string, string[]> = {
    titanium: ["#ffffff", "#f2f6f9", "#e8f0f4", "#f3f8fa"],
    obsidian: ["#0d1620", "#1e2b38", "#233342", "#0f1a25"],
  };
  for (const theme of ["titanium", "obsidian"]) {
    const value = block(`[data-theme="${theme}"]`).get("c-label-5");
    assert.ok(value, `${theme} missing c-label-5`);
    for (const surface of surfaces[theme] ?? []) {
      assert.ok(contrast(value, surface) >= 4.5, `${theme} c-label-5 ${value} on ${surface}: ${contrast(value, surface).toFixed(2)}`);
    }
  }
});

test("focus ring tokens are opaque and clear 3:1 against adjacent surfaces", () => {
  const surfaces: Record<string, string[]> = {
    titanium: ["#ffffff", "#f2f6f9", "#e8f0f4", "#f3f8fa"],
    obsidian: ["#0d1620", "#1e2b38", "#233342", "#0f1a25"],
  };
  for (const theme of ["titanium", "obsidian"]) {
    const value = block(`[data-theme="${theme}"]`).get("sys-focus");
    assert.ok(value, `${theme} missing opaque --sys-focus`);
    for (const surface of surfaces[theme] ?? []) {
      assert.ok(contrast(value, surface) >= 3, `${theme} focus ${value} on ${surface}: ${contrast(value, surface).toFixed(2)}`);
    }
  }
});

test("update page secondary copy maps to readable palette tokens", () => {
  for (const file of ["tokens.css", "titanium.css"]) {
    const source = readFileSync(new URL(`../styles/${file}`, import.meta.url), "utf8");
    assert.match(source, /--update-subtle:\s*var\(--c-label-4\)/, `${file} --update-subtle`);
    assert.match(source, /--update-label:\s*var\(--c-label-2\)/, `${file} --update-label`);
  }
});

test("destructive confirm label stays readable on both themes", () => {
  for (const theme of ["titanium", "obsidian"]) {
    const tokens = block(`[data-theme="${theme}"]`);
    const fg = tokens.get("sys-danger-ink");
    const fill = tokens.get("c-red-400");
    assert.ok(fg && fill, theme);
    assert.ok(contrast(fg, fill) >= 4.5, `${theme}: ${contrast(fg, fill).toFixed(2)}`);
  }
});
