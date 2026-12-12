import test from "node:test";
import assert from "node:assert/strict";
import { cueFor, isAudioClockStalled, needsAudioResume, playCue, setNativeSoundPlayer, shouldPlayCue } from "./sound.ts";

const base = { role: null, checked: null, disabled: false, optOut: false };

test("switches and checkboxes chime by next state, plain controls tap, disabled ones stay silent", () => {
  assert.equal(cueFor(base), "tap");
  assert.equal(cueFor({ ...base, role: "switch", checked: "false" }), "on");
  assert.equal(cueFor({ ...base, role: "switch", checked: "true" }), "off");
  assert.equal(cueFor({ ...base, role: "checkbox", checked: "false" }), "on");
  assert.equal(cueFor({ ...base, role: "checkbox", checked: "true" }), "off");
  assert.equal(cueFor({ ...base, disabled: true }), null);
  assert.equal(cueFor({ ...base, optOut: true }), null);
});

test("user-gesture cues play even in non-activating hidden popovers while passive cues stay silent", () => {
  assert.equal(shouldPlayCue(false, "visible", true), false);
  assert.equal(shouldPlayCue(true, "hidden", false), false);
  assert.equal(shouldPlayCue(true, "hidden", true), true);
  assert.equal(shouldPlayCue(true, "visible", false), true);
});

test("WebKit suspended/interrupted states require resume and frozen audio clocks trigger reset", () => {
  assert.equal(needsAudioResume("suspended"), true);
  assert.equal(needsAudioResume("interrupted"), true);
  assert.equal(needsAudioResume("running"), false);
  assert.equal(needsAudioResume("closed"), false);

  assert.equal(isAudioClockStalled("running", 2000, 1000, 1.5, 1.5), true);
  assert.equal(isAudioClockStalled("running", 2000, 1000, 2.2, 1.5), false);
  assert.equal(isAudioClockStalled("running", 1400, 1000, 1.5, 1.5), false);
  assert.equal(isAudioClockStalled("suspended", 2000, 1000, 1.5, 1.5), false);
});

test("native sound player receives cues on macOS desktop and clears cleanly", async () => {
  const seen: string[] = [];
  setNativeSoundPlayer(async (cue) => {
    seen.push(cue);
    return true;
  });
  try {
    playCue("on", { fromGesture: true });
    playCue("success", { fromGesture: true });
    await Promise.resolve();
    assert.deepEqual(seen, ["on", "success"]);
  } finally {
    setNativeSoundPlayer(null);
  }
});
