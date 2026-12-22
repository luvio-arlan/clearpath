import assert from "node:assert/strict";
import test from "node:test";
import { timeline } from "./mac-dns-timeline.mjs";

const recovery = "2026-03-04 00:00:02.000 Df kernel[0:10] Family-DNSFailureRecovery-Reassoc-Only";
const reset = (time, id, iface = "en1", proc = "mihomo", flags = "1/0") => [
  `${time} Df kernel[0:10] tcp_connection_summary [private details] interface: ${iface} (skipped: 0)`,
  `so_gencnt: ${id} t_state: ESTABLISHED process: ${proc}:234 flowctl: 0us RST in/out: ${flags}`,
];

test("correlates scoped DNS recovery across midnight and counts unique inbound resets only", async () => {
  const after = "2026-03-04 00:00:03.000";
  const rows = await timeline(
    [
      "2026-03-03 23:59:49.000 Df symptomsd[1:1] recvd wifi dns symptom, all out (1)",
      ...reset("2026-03-03 23:59:50.000", 1),
      recovery,
      ...reset(after, 2, "en1", "verge-mihomo"),
      ...reset(after, 2),
      ...reset(after, 3, "utun3"),
      ...reset(after, 4, "en1", "browser"),
      ...reset(after, 5, "en1", "mihomo", "0/1"),
      ...reset("2026-03-04 00:00:18.000", 6),
    ],
    "en1",
  );
  assert.deepEqual(rows, [{ recovery: "2026-03-04 00:00:02.000", outage: "2026-03-03 23:59:49.000", before: 1, after: 1 }]);
});

test("missing records do not imply DNS failure or invent a recovery", async () => {
  assert.deepEqual(await timeline([], "en0"), []);
  assert.deepEqual(await timeline([recovery], "en0"), [{ recovery: "2026-03-04 00:00:02.000", outage: null, before: 0, after: 0 }]);
});
