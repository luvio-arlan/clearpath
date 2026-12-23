import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("transport window reports deltas and rejects missing, reset or failed samples", () => {
  const run = (after) =>
    spawnSync(
      "sh",
      [
        "-c",
        `
      value=10
      sleep() { value=$AFTER; }
      nstat() {
        shift
        for key do echo "$key $value 0.0"; done
        [ "$value" != 20 ]
      }
      . ./vps-transport-window.sh`,
      ],
      {
        cwd: new URL(".", import.meta.url),
        env: { ...process.env, AFTER: after },
        encoding: "utf8",
      },
    );
  assert.match(run("13").stdout, /TcpOutSegs=3 TcpRetransSegs=3/);
  assert.match(run("10").stdout, /TcpOutSegs=0/);
  for (const value of ["", "9", "20"]) {
    const result = run(value);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, "");
  }
});
