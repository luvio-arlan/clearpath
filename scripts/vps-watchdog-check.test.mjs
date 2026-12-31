import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./vps-watchdog-check.sh", import.meta.url), "utf8");
const inspect = (...args) =>
  spawnSync("sh", ["-s", "--", ...args], {
    input: `
      sysctl() {
        [ "$1" = -n ] || exit 84
        case "$2" in
          kernel.panic) echo 5 ;;
          kernel.hung_task_panic) echo 1 ;;
          kernel.hung_task_timeout_secs) echo confidential ;;
          *) return 1 ;;
        esac
      }
      systemctl() {
        [ "$1" = show ] || exit 85
        case "$2" in
          vps-net-watchdog.timer) echo active ;;
          *) echo confidential; return 1 ;;
        esac
      }
      ${source}`,
    env: { PATH: "/usr/bin:/bin" },
    encoding: "utf8",
  });

test("watchdog checks expose only numeric settings and service states without modifying the host", () => {
  assert.doesNotMatch(source, /\b(?:reboot|shutdown|mkdir|rm|chmod|tee|ping|curl)\b|sysctl\s+-[wp]|systemctl\s+(?:enable|start|disable|stop)/);
  const report = inspect();
  assert.equal(report.status, 0, report.stderr);
  assert.equal(inspect("--check").stdout, report.stdout);
  assert.match(report.stdout, /kernel.hung_task_panic=1/);
  assert.match(report.stdout, /kernel.hung_task_timeout_secs=unknown/);
  assert.match(report.stdout, /vps-net-watchdog.timer.active=active/);
  assert.match(report.stdout, /vps-watchdog.timer.active=unknown/);
  assert.doesNotMatch(report.stdout, /confidential/);
  assert.equal(inspect("--apply").status, 2);
  assert.equal(inspect("--check", "--check").status, 2);
});
