// Engine guardrails used by lint-arch.mjs. Pure functions over { rel, text } so the negative
// samples in lint-engine.test.mjs prove each rule actually fires.

export const PROTOCOL_FILE = "app/helper/src/protocol.rs";
export const KERNEL_FILE = "app/helper/src/kernel.rs";
export const HELPER_COMMANDS = ["Start", "Stop", "Status", "Restore", "Version", "Uninstall"];

function enumVariants(text, name) {
  const m = text.match(new RegExp(`\\benum\\s+${name}\\s*\\{([\\s\\S]*?)\\n\\}`));
  if (!m) return null;
  return m[1]
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("//") && !l.startsWith("#["))
    .map((l) => l.match(/^([A-Z][A-Za-z0-9_]*)/)?.[1])
    .filter(Boolean);
}

export function checkHelperAllowlist(files) {
  const failures = [];
  const protocol = files.find((f) => f.rel === PROTOCOL_FILE);
  const variants = protocol ? enumVariants(protocol.text, "Command") : null;
  const expected = [...HELPER_COMMANDS].sort().join(",");
  if (!variants || [...variants].sort().join(",") !== expected) {
    failures.push(
      `[HELPER_COMMAND_ALLOWLIST] ${PROTOCOL_FILE}: 'enum Command' must list exactly ${HELPER_COMMANDS.join(" / ")} (found: ${variants?.join(", ") ?? "none"}).\n` +
        `  Why: The helper runs as root/SYSTEM; every extra verb is new privileged attack surface.\n` +
        `  Fix: Keep the six allowlisted commands; express new needs as arguments the helper validates, after a design review.`
    );
  }
  for (const { rel, text } of files) {
    if (rel === PROTOCOL_FILE) continue;
    text.split("\n").forEach((line, idx) => {
      if (line.trim().startsWith("//")) return;
      if (/\benum\s+(?:Helper)?Command\b/.test(line) || /#\[serde\([^)]*tag\s*=\s*"cmd"/.test(line)) {
        failures.push(
          `[HELPER_COMMAND_ALLOWLIST] ${rel}:${idx + 1}: helper command type declared outside ${PROTOCOL_FILE}.\n` +
            `  Fix: Use the shared enum from ${PROTOCOL_FILE} (the app includes it via #[path]).`
        );
      }
    });
  }
  return failures;
}

const SPAWN_RE = /\b(?:Command::new|silent_(?:std_)?command|tool(?:_blocking)?)\s*\(([^;]*)/;
const CORE_RE = /mihomo|clash|core_bin|CORE_BIN|CORE_NAME/i;

export function checkCoreSpawn(files) {
  const failures = [];
  for (const { rel, text } of files) {
    if (rel === KERNEL_FILE) continue;
    text.split("\n").forEach((line, idx) => {
      if (line.trim().startsWith("//")) return;
      const args = line.match(SPAWN_RE)?.[1];
      if (args && CORE_RE.test(args)) {
        failures.push(
          `[NO_CORE_SPAWN_OUTSIDE_HELPER] ${rel}:${idx + 1}: mihomo process spawned outside ${KERNEL_FILE} (${line.trim()}).\n` +
            `  Why: Only the helper's kernel supervisor verifies the SHA-256, sanitizes the config and runs '-t' first.\n` +
            `  Fix: Send an allowlisted Start/Stop to the helper (engine::helper_client) instead of launching the core.`
        );
      }
    });
  }
  return failures;
}
