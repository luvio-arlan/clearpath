import assert from "node:assert/strict";
import test from "node:test";
import { HOST_PAGES, discardsProxyDraft, isPage, observesProxySnapshot, proxyPage, switchWorkspace, workspaceFor } from "./workspace.ts";

test("separates subscription/proxy pages from VPS pages while sharing settings", () => {
  assert.equal(workspaceFor("settings", null), "proxy");
  assert.equal(workspaceFor("settings", "daily"), "proxy");
  assert.equal(workspaceFor("settings", "bogus"), "proxy");
  assert.equal(workspaceFor("settings", "pro"), "vps");
  assert.equal(workspaceFor("settings", "vps"), "vps");
  assert.equal(switchWorkspace("proxy", "settings"), "settings");
  assert.equal(switchWorkspace("vps", "settings"), "settings");

  for (const key of ["proxy", "profiles", "rules", "activity", "config", "compose", "wifi", "shield"] as const) {
    assert.ok(isPage(key));
    assert.equal(workspaceFor(key, "vps"), "proxy");
    assert.equal(switchWorkspace("proxy", key), key);
    assert.equal(switchWorkspace("vps", key), "overview");
  }

  for (const key of HOST_PAGES) {
    assert.ok(isPage(key));
    assert.equal(workspaceFor(key, "proxy"), "vps");
    assert.equal(switchWorkspace("vps", key), key);
    assert.equal(switchWorkspace("proxy", key), "proxy");
  }
});

test("host overview stays separate from the local dashboard and invalid links are ignored", () => {
  assert.equal(proxyPage("overview"), null);
  assert.equal(proxyPage("proxy"), "overview");
  assert.equal(proxyPage("profiles"), "subs");
  assert.equal(isPage("constructor"), false);
  assert.equal(isPage("toString"), false);
  assert.equal(isPage(null), false);
});

test("only destinations which unmount the profile editor need a draft warning", () => {
  assert.equal(discardsProxyDraft(true, "profiles"), false);
  assert.equal(discardsProxyDraft(true, "proxy"), false);
  assert.equal(discardsProxyDraft(true, "compose"), false);
  assert.equal(discardsProxyDraft(true, "settings"), true);
  assert.equal(discardsProxyDraft(true, "overview"), true);
  assert.equal(discardsProxyDraft(false, "wifi"), false);
});

test("proxy pages subscribe where samples affect live readings, connection state or controller availability", () => {
  assert.equal(observesProxySnapshot("overview", 0, "loading"), false);
  assert.equal(observesProxySnapshot("overview", 1, "loading"), true);
  assert.equal(observesProxySnapshot("compose", 0, "loading"), true);
  for (const view of ["config", "rules", "activity"] as const) assert.equal(observesProxySnapshot(view, 1, "running"), false);
  for (const phase of [null, "unsupported", "installing", "starting", "recovering", "running"] as const) {
    assert.equal(observesProxySnapshot("overview", 0, phase), true);
  }
  for (const phase of ["stopped", "notInstalled", "failed", "needsUpdate"] as const) {
    assert.equal(observesProxySnapshot("overview", 0, phase), false);
    assert.equal(observesProxySnapshot("overview", 1, phase), false);
  }
  assert.equal(observesProxySnapshot("subs", 0, "running"), false);
  assert.equal(observesProxySnapshot("subs", 1, "running"), true);
  assert.equal(observesProxySnapshot("compose", 0, "running"), true);
});
