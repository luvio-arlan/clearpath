import { test } from "node:test";
import assert from "node:assert/strict";
import { digitIndex, hasOpenOverlay, isTypingTarget, pageAtIndex, resolveAppShortcut } from "./shortcuts.ts";

const asTarget = (value: object): EventTarget => value as EventTarget;

test("digits 1-9 map to zero-based indexes and other keys are ignored", () => {
  assert.equal(digitIndex("1"), 0);
  assert.equal(digitIndex("9"), 8);
  assert.equal(digitIndex("0"), null);
  assert.equal(digitIndex("a"), null);
  assert.equal(digitIndex("12"), null);
});

test("page lookup is bounds-checked", () => {
  const pages = ["proxy", "profiles", "rules"];
  assert.equal(pageAtIndex(0, pages), "proxy");
  assert.equal(pageAtIndex(2, pages), "rules");
  assert.equal(pageAtIndex(3, pages), null);
  assert.equal(pageAtIndex(-1, pages), null);
  assert.equal(pageAtIndex(0, []), null);
  assert.equal(pageAtIndex(1.5, pages), null);
});

test("typing targets swallow plain-letter shortcuts", () => {
  assert.equal(isTypingTarget(asTarget({ tagName: "input" })), true);
  assert.equal(isTypingTarget(asTarget({ tagName: "textarea" })), true);
  assert.equal(isTypingTarget(asTarget({ tagName: "select" })), true);
  assert.equal(isTypingTarget(asTarget({ tagName: "div", isContentEditable: true })), true);
  assert.equal(isTypingTarget(asTarget({ tagName: "button", getAttribute: () => null })), false);
  assert.equal(isTypingTarget(null), false);
  assert.equal(isTypingTarget(asTarget({ tagName: "span", getAttribute: (name: string) => (name === "role" ? "textbox" : null) })), true);
});

test("open dialogs or menus suppress app shortcuts", () => {
  const doc = (value: string | null) => ({ querySelector: () => value });
  assert.equal(hasOpenOverlay(doc('[role="dialog"]')), true);
  assert.equal(hasOpenOverlay(doc(null)), false);
});

test("resolveAppShortcut maps combos and respects overlays, typing and composition", () => {
  const pages = ["proxy", "profiles", "rules"];
  assert.deepEqual(resolveAppShortcut({ key: "k", metaKey: true }, pages, false), { kind: "palette" });
  for (const key of ["1", ",", "k", "\\"])
    assert.equal(resolveAppShortcut({ key, metaKey: true, target: asTarget({ tagName: "textarea" }) }, pages, false), null);
  assert.deepEqual(resolveAppShortcut({ key: "k", metaKey: true }, pages, true), null);
  assert.deepEqual(resolveAppShortcut({ key: "K", ctrlKey: true }, pages, true), null);
  assert.deepEqual(resolveAppShortcut({ key: ",", metaKey: true }, pages, false), { kind: "settings" });
  assert.equal(resolveAppShortcut({ key: ",", metaKey: true }, pages, true), null);
  assert.deepEqual(resolveAppShortcut({ key: "\\", metaKey: true }, pages, false), { kind: "workspace" });
  assert.deepEqual(resolveAppShortcut({ key: "2", metaKey: true }, pages, false), { kind: "page", page: "profiles" });
  assert.equal(resolveAppShortcut({ key: "4", metaKey: true }, pages, false), null);
  assert.deepEqual(resolveAppShortcut({ key: "?", shiftKey: true }, pages, false), { kind: "help" });
  assert.equal(resolveAppShortcut({ key: "?", shiftKey: true, target: asTarget({ tagName: "input" }) }, pages, false), null);
  assert.equal(resolveAppShortcut({ key: "?", shiftKey: true }, pages, true), null);
  assert.equal(resolveAppShortcut({ key: "k", metaKey: true, isComposing: true }, pages, false), null);
  assert.equal(resolveAppShortcut({ key: "1", metaKey: true, shiftKey: true }, pages, false), null);
});
