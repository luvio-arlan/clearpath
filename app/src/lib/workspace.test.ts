import assert from "node:assert/strict";
import test from "node:test";
import { HOST_PAGES, discardsProxyDraft, isPage, proxyPage, switchWorkspace, workspaceFor } from "./workspace.ts";

test("defaults to daily, keeps shared destinations and opens deep links without changing the preference", () => {
  for (const key of ["proxy", "profiles", "settings"] as const) {
    assert.equal(workspaceFor(key, null), "daily");
    assert.equal(workspaceFor(key, "bogus"), "daily");
    assert.equal(workspaceFor(key, "pro"), "pro");
    assert.equal(switchWorkspace("daily", key), key);
  }
  for (const key of [...HOST_PAGES, "wifi", "shield", "config", "activity", "rules", "compose"] as const) {
    assert.ok(isPage(key));
    assert.equal(workspaceFor(key, "daily"), "pro");
    assert.equal(switchWorkspace("daily", key), "proxy");
    assert.equal(switchWorkspace("pro", key), key);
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
