import test from "node:test";
import assert from "node:assert/strict";
import { parseNodeInput, validateNodeInput } from "./nodeInput.ts";

test("node JSON accepts an object with a nonblank host and preserves typed fields", () => {
  for (const invalid of ["null", "[]", '"host"', '{"host":4}', '{"host":"  "}', '{"host":"node.test","sshPort":"22"}']) {
    assert.throws(() => parseNodeInput(invalid));
  }
  assert.deepEqual(parseNodeInput('{"host":" node.test ","vlessPort":443}'), {
    host: "node.test",
    panelUrl: "",
    vlessPort: 443,
    source: "ai-handoff",
  });
});

test("node quota and ports reject invalid numbers; integer reset days are clamped", () => {
  const base = { host: "node.test", panelUrl: "" };
  for (const fields of [
    { resetDay: 1.5 },
    { resetDay: NaN },
    { monthlyTotalGb: 0 },
    { monthlyTotalGb: Infinity },
    { vlessPort: 0 },
    { vlessPort: 22.5 },
    { sshPort: 65536 },
    { sshPort: NaN },
  ]) {
    assert.throws(() => validateNodeInput({ ...base, ...fields }));
  }
  assert.equal(validateNodeInput({ ...base, resetDay: 40, sshPort: 65535 }).resetDay, 31);
  assert.equal(validateNodeInput({ ...base, resetDay: 0, vlessPort: 1 }).resetDay, 1);
});
