import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAiDeployPrompt,
  buildWifiOptimizePrompt,
  describePanelTransport,
} from "./diagnostic.ts";

test("describePanelTransport distinguishes secure and plaintext modes", () => {
  assert.equal(describePanelTransport(""), null);
  assert.equal(describePanelTransport(undefined), null);
  assert.equal(describePanelTransport("ssh-tunnel")?.secure, true);
  assert.equal(describePanelTransport("tls")?.secure, true);
  assert.equal(describePanelTransport("paused")?.secure, true);
  assert.equal(describePanelTransport("plaintext")?.secure, false);
});

test("buildAiDeployPrompt adapts handoff script for Windows vs macOS", () => {
  const macPrompt = buildAiDeployPrompt("macos");
  assert.match(macPrompt, /cockpit-handoff\.sh/);
  assert.doesNotMatch(macPrompt, /cockpit-handoff\.ps1/);

  const winPrompt = buildAiDeployPrompt("windows");
  assert.match(winPrompt, /cockpit-handoff\.ps1/);
  assert.match(winPrompt, /%USERPROFILE%/);
});

test("buildWifiOptimizePrompt adapts baseline guidance for Windows without report", () => {
  const macPrompt = buildWifiOptimizePrompt(null, null, "macos");
  assert.match(macPrompt, /mac-wifi-diag\.sh/);

  const winPrompt = buildWifiOptimizePrompt(null, null, "windows");
  assert.match(winPrompt, /netsh wlan show interfaces/);
  assert.doesNotMatch(winPrompt, /mac-wifi-diag\.sh/);
});
