import test from "node:test";
import assert from "node:assert/strict";
import { detectBrowserPlatform, isWindowsPlatform } from "./platform.ts";
import { readCachedTheme } from "./theme.ts";

test("preview uses the persisted theme unless the URL explicitly selects a skin", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { search: "" },
      localStorage: { getItem: () => "obsidian" },
    },
  });
  try {
    assert.equal(readCachedTheme(), "obsidian");
    assert.equal(readCachedTheme("?theme=titanium"), "titanium");
    assert.equal(readCachedTheme("?theme=invalid"), "obsidian");
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("detectBrowserPlatform honors explicit query string override", () => {
  const win = detectBrowserPlatform("?platform=windows", "Mozilla/5.0 (Macintosh; Intel Mac OS X)");
  assert.equal(win.os, "windows");
  assert.equal(win.framelessWindow, true);
  assert.equal(win.supportsTrayTitle, false);
  assert.equal(isWindowsPlatform(win), true);

  const mac = detectBrowserPlatform("?platform=macos", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
  assert.equal(mac.os, "macos");
  assert.equal(mac.framelessWindow, false);
  assert.equal(mac.supportsTrayTitle, true);
  assert.equal(isWindowsPlatform(mac), false);
});

test("detectBrowserPlatform infers Windows and macOS from userAgent", () => {
  const winUa = detectBrowserPlatform("", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36");
  assert.equal(winUa.os, "windows");
  assert.equal(winUa.arch, "x86_64");
  assert.equal(winUa.framelessWindow, true);
  assert.equal(winUa.supportsTrayTitle, false);

  const winArm = detectBrowserPlatform("", "Mozilla/5.0 (Windows NT 10.0; ARM64)");
  assert.equal(winArm.os, "windows");
  assert.equal(winArm.arch, "aarch64");

  const macUa = detectBrowserPlatform("", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
  assert.equal(macUa.os, "macos");
  assert.equal(macUa.framelessWindow, false);
  assert.equal(macUa.supportsTrayTitle, true);
});

test("isWindowsPlatform safely handles nullish values", () => {
  assert.equal(isWindowsPlatform(null), false);
  assert.equal(isWindowsPlatform(undefined), false);
});
