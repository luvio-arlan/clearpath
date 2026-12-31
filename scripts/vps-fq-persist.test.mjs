import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const installer = readFileSync(new URL("./vps-fq-persist.sh", import.meta.url), "utf8");
// Extract the embedded payload without invoking its installer on the test machine.
const helper = installer.split("<<'EOF'\n")[1].split("\nEOF\n")[0];

function run({ route = "default via gateway dev eth0 proto dhcp", qdisc = "qdisc fq 0: root", args = [], written = "fq", fail = "" } = {}) {
  return spawnSync(
    "sh",
    [
      "-c",
      `
        ip() { [ "$FAIL" != ip ] || return 1; printf '%s\\n' "$ROUTE"; }
        sysctl() { echo fq; }
        sleep() { :; }
        tc() {
          if [ "$2" = show ]; then
            [ "$FAIL" != tc ] || return 1
            printf '%s\\n' "$QDISC"
          elif [ "$2" = replace ]; then
            echo "WRITE $*"
            [ "$FAIL" != replace ] || return 1
            QDISC="qdisc $WRITTEN 0: root"
          else exit 96; fi
        }
        ${helper}`,
      "sh",
      ...args,
    ],
    { encoding: "utf8", env: { ...process.env, ROUTE: route, QDISC: qdisc, WRITTEN: written, FAIL: fail } },
  );
}

test("leaves existing fq and verified mq leaves alone, including on repeated boot", () => {
  for (const qdisc of ["qdisc fq 8001: root refcnt 2", "qdisc mq 0: root\nqdisc fq 0: parent :1\nqdisc fq 0: parent :2"]) {
    const result = run({ qdisc });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /WRITE/);
  }
});

test("never replaces shaped, virtual, ambiguous or unobservable uplinks", () => {
  for (const scenario of [
    { qdisc: "qdisc cake 1: root" },
    { qdisc: "qdisc fq_codel 12: root" },
    { qdisc: "qdisc mq 0: root\nqdisc fq_codel 0: parent :1" },
    { qdisc: "qdisc mq 0: root" },
    { qdisc: "qdisc noqueue 0: root" },
    { route: "default dev tun0", qdisc: "qdisc pfifo_fast 0: root" },
    { route: "default dev eth0\ndefault dev eth1" },
    { route: "default nexthop dev eth0 weight 1 nexthop dev eth1 weight 1" },
    { route: "" },
    { fail: "ip" },
    { fail: "tc" },
  ]) {
    const result = run(scenario);
    assert.notEqual(result.status, 0, JSON.stringify(scenario));
    assert.doesNotMatch(result.stdout, /WRITE/);
  }
});

test("checks before changing an implicit default, then verifies the real queue", () => {
  const qdisc = "qdisc fq_codel 0: root refcnt 2";
  const preflight = run({ qdisc, args: ["--check"] });
  assert.equal(preflight.status, 0, preflight.stderr);
  assert.doesNotMatch(preflight.stdout, /WRITE/);
  assert.match(preflight.stdout, /action=replace/);
  const result = run({ qdisc });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /WRITE qdisc replace dev eth0 root fq/);
  assert.notEqual(run({ qdisc, written: "fq_codel" }).status, 0);
  assert.notEqual(run({ qdisc, fail: "replace" }).status, 0);
});

test("guard-only installation backs up once, avoids service changes and restores the old helper if verification fails", (t) => {
  const root = mkdtempSync(join(tmpdir(), "cp-queue-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  const backup = join(root, "backups");
  for (const d of [bin, backup, join(root, "system")]) mkdirSync(d);
  for (const [name, body] of Object.entries({
    id: "echo 0",
    flock: "exit 0",
    systemctl: '[ "$1" = is-enabled ] || exit 87',
    ip: "echo default dev eth0",
    tc: `[ "$2" = show ] || exit 86
if [ "$BREAK" = 1 ] && grep -q "Managed by Clearpath" "$TARGET"; then exit 89; fi
echo qdisc fq 0: root`,
  })) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }
  const code = installer.replaceAll("/usr/local/sbin", bin).replaceAll("/etc/systemd/system", join(root, "system")).replaceAll("/var/backups", backup);
  assert.doesNotMatch(code, /\/(?:usr|etc|var)\/(?:local|systemd|backups)\//);
  const path = join(bin, "vps-fq-qdisc");
  const old = '#!/bin/sh\nexec tc qdisc replace dev "$IFACE" root fq\n';
  writeFileSync(path, old);
  chmodSync(path, 0o755);
  const unit = code.split('cat > "$unit_tmp" <<EOF\n')[1].split("\nEOF\n")[0].replace("$HELPER", path);
  writeFileSync(join(root, "system/vps-fq-qdisc.service"), `${unit}\n`);
  const install = (fault, ...args) =>
    spawnSync("sh", ["-s", "--", ...args], {
      input: code,
      env: { PATH: `${bin}:/usr/bin:/bin`, TARGET: path, BREAK: fault ? "1" : "0" },
      encoding: "utf8",
    });
  const implicit = install(false);
  assert.equal(implicit.status, 0, implicit.stderr);
  assert.match(implicit.stdout, /action=keep/);
  assert.equal(readFileSync(path, "utf8"), old);
  assert.deepEqual(readdirSync(backup), []);
  assert.equal(install(false, "--check", "--apply").status, 2);
  assert.notEqual(install(true, "--guard-only").status, 0);
  assert.equal(readFileSync(path, "utf8"), old);
  const good = install(false, "--guard-only");
  assert.equal(good.status, 0, good.stderr);
  assert.equal(readFileSync(path, "utf8"), `${helper}\n`);
  const again = install(false, "--guard-only");
  assert.equal(again.status, 0, again.stderr);
  assert.doesNotMatch(again.stdout, /backup=/);
  const backups = readdirSync(backup);
  assert.equal(backups.length, 2);
  for (const b of backups) assert.equal(readFileSync(join(backup, b, "helper"), "utf8"), old);
  writeFileSync(path, "#!/bin/sh\nexit 0\n");
  assert.notEqual(install(false, "--guard-only").status, 0);
  assert.equal(readFileSync(path, "utf8"), "#!/bin/sh\nexit 0\n");
});
