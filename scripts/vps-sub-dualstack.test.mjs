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

test("injected DNS header uses IP-literal DoH bootstrap, pre-seeded hosts, and Tailscale MagicDNS filter", () => {
  assert.match(script, /use-hosts:\s*true/);
  assert.match(script, /direct-nameserver-follow-policy:\s*true/);
  assert.match(script, /https:\/\/223\.5\.5\.5\/dns-query/);
  assert.match(script, /cloudflare-dns\.com:\s*\[1\.1\.1\.1,\s*1\.0\.0\.1\]/);
  assert.match(script, /\+\.ts\.net/);
});
