import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkCoreSpawn, checkHelperAllowlist, KERNEL_FILE, PROTOCOL_FILE } from "./lint-engine.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Windows checkouts use CRLF; the mutations below match LF.
const protocolText = fs.readFileSync(path.join(ROOT, PROTOCOL_FILE), "utf8").replace(/\r\n/g, "\n");

test("the real protocol passes the allowlist", () => {
  assert.deepEqual(checkHelperAllowlist([{ rel: PROTOCOL_FILE, text: protocolText }]), []);
});

test("an extra privileged verb fails HELPER_COMMAND_ALLOWLIST", () => {
  const widened = protocolText.replace("    Uninstall,\n", "    Uninstall,\n    Exec(String),\n");
  assert.notEqual(widened, protocolText);
  const out = checkHelperAllowlist([{ rel: PROTOCOL_FILE, text: widened }]);
  assert.equal(out.length, 1);
  assert.match(out[0], /HELPER_COMMAND_ALLOWLIST.*found: .*Exec/);
});

test("a dropped verb or a second command enum elsewhere fails", () => {
  const narrowed = protocolText.replace("    Restore,\n", "");
  assert.equal(checkHelperAllowlist([{ rel: PROTOCOL_FILE, text: narrowed }]).length, 1);
  const shadow = { rel: "app/src-tauri/src/engine/rogue.rs", text: '#[serde(tag = "cmd")]\npub enum Command { Shell }\n' };
  const out = checkHelperAllowlist([{ rel: PROTOCOL_FILE, text: protocolText }, shadow]);
  assert.equal(out.length, 2);
  assert.ok(out.every((f) => f.includes("rogue.rs")));
});

test("spawning the core outside the helper kernel fails NO_CORE_SPAWN_OUTSIDE_HELPER", () => {
  const bad = [
    { rel: "app/src-tauri/src/engine/commands.rs", text: 'let c = silent_command("/opt/mihomo").arg("-d");' },
    { rel: "app/helper/src/service/macos.rs", text: "let c = std::process::Command::new(paths::core_bin());" },
    { rel: "app/helper/src/sys.rs", text: 'let c = tool_blocking("verge-mihomo");' },
  ];
  const out = checkCoreSpawn(bad);
  assert.equal(out.length, 3);
  assert.ok(out.every((f) => f.startsWith("[NO_CORE_SPAWN_OUTSIDE_HELPER]")));
});

test("the kernel supervisor and unrelated tools stay allowed", () => {
  const ok = [
    { rel: KERNEL_FILE, text: "let mut cmd = tokio::process::Command::new(paths::core_bin());" },
    { rel: "app/helper/src/netrestore/macos.rs", text: 'run(NETWORKSETUP, &["-getdnsservers", svc]).await;' },
    { rel: "app/src-tauri/src/engine/install.rs", text: '// Command::new("mihomo") is forbidden here' },
    { rel: "app/src-tauri/src/engine/install.rs", text: 'silent_command("/usr/bin/osascript").arg(script)' },
  ];
  assert.deepEqual(checkCoreSpawn(ok), []);
});
