import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

// 仅替代 Linux ss，照常运行脚本的输入校验、筛选和汇总。
function probe(rows, port = "8443", status = 0) {
  const shell = process.platform === "win32" ? `${process.env.ProgramFiles}\\Git\\bin\\bash.exe` : "sh";
  const command = `
    ss() {
      [ "$*" = "-HntoiO state established sport = :8443" ] || return 99
      printf '%s\\n' "$ROWS"
      return "$STATUS"
    }
    . ./vps-tcp-keepalive.sh
  `;
  return spawnSync(shell, ["-c", command, "probe", port], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, ROWS: rows.join("\n"), STATUS: String(status) },
    encoding: "utf8",
  });
}

test("idle TCP probe separates keepalive, no timer, busy and incomplete records without printing endpoints", () => {
  const result = probe([
    "0 0 local:8443 peer:1 timer:(keepalive,23sec,0) bbr lastsnd:60000 lastrcv:61000",
    "0 0 local:8443 peer:2 bbr lastrcv:120000 lastsnd:90000",
    "0 0 local:8443 peer:3 timer:(on,200ms,1) bbr lastsnd:90000 lastrcv:90000",
    "0 0 local:8443 peer:4 bbr lastsnd:59999 lastrcv:90000",
    "0 0 local:8443 peer:5 bbr lastsnd:90000 lastrcv:13",
    "0 24 local:8443 peer:6 bbr lastsnd:90000 lastrcv:90000",
    "10 0 local:8443 peer:7 bbr lastsnd:90000 lastrcv:90000",
    "0 0 local:8443 peer:8 bbr lastsnd:90000",
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "idle_60s=2 keepalive=1 no_timer=1 excluded=5 unknown=1");
  assert.equal(result.stderr, "");
});

test("empty sample is distinct from a failed ss command, even if ss printed partial output", () => {
  const empty = probe([]);
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(empty.stdout.trim(), "idle_60s=0 keepalive=0 no_timer=0 excluded=0 unknown=0");
  const failure = probe(["0 0 local:8443 peer:1 bbr lastrcv:90000 lastsnd:90000"], "8443", 1);
  assert.equal(failure.status, 1);
  assert.equal(failure.stdout, "");
  assert.doesNotMatch(failure.stderr, /peer|local:8443/);
});

test("invalid port never becomes an ss filter", () => {
  for (const port of ["", "0", "65536", "-1", "8443 or sport = :22"]) {
    assert.equal(probe([], port).status, 2);
  }
});
