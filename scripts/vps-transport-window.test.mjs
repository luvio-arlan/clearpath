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

test("transport windows allow bounded sampling without changing nstat history", () => {
  function sample(seconds, simulate = "none") {
    return spawnSync(
      "sh",
      [
        "-c",
        `
        value=2
        sleep() { [ "$1" = "$WINDOW" ] || exit 90; value=5; }
        nstat() {
          [ "$1" = "-asz" ] || exit 91
          shift
          for key do
            if [ "$key" = "TcpExtListenDrops" ] && [ "$value" = 5 ]; then
              case "$SIMULATE" in
                missing) continue ;;
                duplicate) echo "$key 5 0.0" ;;
                malformed) echo "$key unknown 0.0"; continue ;;
              esac
            fi
            echo "$key $value 0.0"
          done
        }
        . ./vps-transport-window.sh`,
        "sh",
        seconds,
      ],
      {
        cwd: new URL(".", import.meta.url),
        env: { ...process.env, WINDOW: seconds, SIMULATE: simulate },
        encoding: "utf8",
      },
    );
  }
  for (const seconds of ["5", "60", "300"]) {
    const result = sample(seconds);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`^window=${seconds}s `));
    for (const k of ["TcpExtTCPSynRetrans", "TcpExtListenDrops", "TcpExtTCPMemoryPressures", "UdpInDatagrams"]) {
      assert.match(result.stdout, new RegExp(`${k}=3\\b`));
    }
  }
  for (const invalid of ["", "-1", "0", "04", "4", "301", "12345", "5.0", "5 x"]) {
    assert.equal(sample(invalid).status, 2);
  }
  for (const mode of ["missing", "duplicate", "malformed"]) {
    const result = sample("10", mode);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, "");
  }
});
