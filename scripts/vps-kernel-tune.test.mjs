import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const source = readFileSync(new URL("./vps-kernel-tune.sh", import.meta.url), "utf8");
const invoke = (...args) => spawnSync("sh", ["-s", "--", ...args], { input: source, encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });

test("one preview generates every memory tier without Linux tools or privileges", () => {
  assert.match(source, /--print/);
  for (const [memory, buf, ct, pages] of [
    [512, 16777216, 65536, 24576],
    [850, 16777216, 65536, 24576],
    [851, 16777216, 131072, 32768],
    [1800, 16777216, 131072, 32768],
    [1801, 33554432, 262144, 65536],
  ]) {
    const result = invoke("--print", memory);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /net.core.default_qdisc = fq/);
    assert.match(result.stdout, new RegExp(`net.core.rmem_max = ${buf}\\n`));
    assert.match(result.stdout, new RegExp(`net.ipv4.tcp_mem = .* ${pages}\\n`));
    assert.match(result.stdout, new RegExp(`nf_conntrack_max = ${ct}\\n`));
    assert.doesNotMatch(result.stdout, /tcp_adv_win_scale|tcp_tw_reuse/);
  }
  for (const memory of ["0", "0x1", "-1", "1.5", "9999999999999", "1 2"]) {
    assert.equal(invoke("--print", memory).status, 2);
  }
  assert.equal(invoke("--invalid").status, 2);
  assert.equal(invoke("--check", "1024").status, 2);
  assert.doesNotMatch(source, /sysctl --system|tcp_metrics flush/);
});

test("audit is read-only, failed apply rolls back and subsequent runs converge", (t) => {
  const root = mkdtempSync(join(tmpdir(), "cp-tune-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = invoke("--print", "1024").stdout;
  const knobs = join(root, "knobs");
  const buckets = join(root, "buckets");
  const backup = join(root, "backups");
  const profile = join(root, "etc/sysctl.d/99-vps-tuning.conf");
  const script = source
    .replaceAll("/etc/", `${root}/etc/`)
    .replaceAll("/var/backups", backup)
    .replaceAll("/proc/meminfo", `${root}/meminfo`)
    .replaceAll("/sys/module/nf_conntrack/parameters/hashsize", buckets)
    .replaceAll("/sys/module/", `${root}/modules/`);
  assert.ok(script.includes(`SYSCTL_FILE=${profile}`));
  assert.ok(script.includes(`HASH=${buckets}`));
  assert.doesNotMatch(script.replaceAll(root, "TEST_ROOT"), /[><= ]\/(?:sys|etc|proc|var)\//);
  mkdirSync(knobs);
  mkdirSync(join(root, "etc/sysctl.d"), { recursive: true });
  writeFileSync(profile, "old settings\n");
  writeFileSync(join(root, "meminfo"), "MemTotal: 1048576 kB\n");
  writeFileSync(buckets, "16000\n");
  const put = (name, value) => writeFileSync(join(knobs, name), value);
  for (const [, name, value] of base.matchAll(/^-?([a-z0-9_.]+) = (.*)$/gm)) put(name, value);
  put("net.netfilter.nf_conntrack_count", "10");
  put("net.ipv4.tcp_congestion_control", "cubic");
  const run = (mode, fault = false) =>
    spawnSync("sh", ["-s", "--", ...(mode ? [mode] : [])], {
      input: `
        id() { echo 0; }
        getconf() { echo 4096; }
        flock() { :; }
        modprobe() { :; }
        ip() { echo default dev eth0; }
        sysctl() {
          if [ "$1" = -n ]; then
            IFS= read -r v < "$KNOBS/$2" || :
            echo "$v"
          elif [ "$1" = -p ]; then
            while read -r key op value; do printf '%s' "$value" > "$KNOBS/$key"; done < "$2"
            if [ "$FAULT" = yes ] && [ "$(basename "$2")" = runtime.new ]; then return 1; fi
          else exit 71; fi
        }
        ${script}`,
      env: { PATH: "/usr/bin:/bin", KNOBS: knobs, FAULT: fault ? "yes" : "no" },
      encoding: "utf8",
    });
  const cc = () => readFileSync(join(knobs, "net.ipv4.tcp_congestion_control"), "utf8");
  const audit = run("--check");
  const implicit = run();
  assert.equal(implicit.status, 0, implicit.stderr);
  assert.equal(implicit.stdout, audit.stdout);
  assert.equal(audit.status, 0, audit.stderr);
  assert.match(audit.stdout, /drift=net.ipv4.tcp_congestion_control/);
  assert.equal(cc(), "cubic");
  assert.equal(readFileSync(buckets, "utf8"), "16000\n");
  const failed = run("--apply", true);
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /restoring previous settings/);
  assert.equal(readFileSync(profile, "utf8"), "old settings\n");
  assert.equal(readFileSync(buckets, "utf8"), "16000\n");
  assert.equal(cc(), "cubic");
  const applied = run("--apply");
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(applied.stdout, /baseline=matched/);
  assert.equal(cc(), "bbr");
  assert.equal(readFileSync(buckets, "utf8"), "32768\n");
  assert.equal(readFileSync(profile, "utf8").replaceAll(root, ""), base);
  assert.equal(run("--apply").status, 0);
  assert.equal(readdirSync(backup).length, 2);
});
