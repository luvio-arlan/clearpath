import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const script = fs.readFileSync(new URL("./vps-sub-dualstack.sh", import.meta.url), "utf8");

test("systemd sandbox permits AF_NETLINK required by ip -6 addr global IPv6 detection", () => {
  assert.match(script, /\["ip",\s*"-6",\s*"addr",\s*"show",\s*"scope",\s*"global"\]/);
  const restrictLine = script.match(/^RestrictAddressFamilies=(.+)$/m);
  assert.ok(restrictLine, "missing RestrictAddressFamilies in systemd unit");
  const families = restrictLine[1].trim().split(/\s+/);
  for (const required of ["AF_INET", "AF_INET6", "AF_UNIX", "AF_NETLINK"]) {
    assert.ok(families.includes(required), `RestrictAddressFamilies missing ${required}: ${restrictLine[0]}`);
  }
});
