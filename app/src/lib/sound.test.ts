import test from "node:test";
import assert from "node:assert/strict";
import { cueFor } from "./sound.ts";

const base = { role: null, checked: null, disabled: false, optOut: false };

test("switches chime by their next state, plain controls tap, disabled ones stay silent", () => {
  assert.equal(cueFor(base), "tap");
  assert.equal(cueFor({ ...base, role: "switch", checked: "false" }), "on");
  assert.equal(cueFor({ ...base, role: "switch", checked: "true" }), "off");
  assert.equal(cueFor({ ...base, disabled: true }), null);
  assert.equal(cueFor({ ...base, optOut: true }), null);
});
