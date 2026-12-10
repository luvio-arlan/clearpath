import test from "node:test";
import assert from "node:assert/strict";
import { assetUrl, LOCK, lockEntry, parseArgs, sha256, sidecarName, tarCommand } from "./prepare-engine.mjs";

const RELEASE_TRIPLES = ["aarch64-apple-darwin", "x86_64-apple-darwin", "x86_64-pc-windows-msvc"];

test("every release target has a pinned, well-formed core build", () => {
  assert.match(LOCK.mihomo.version, /^v\d+\.\d+\.\d+$/);
  assert.match(LOCK.mihomo.license.sha256, /^[0-9a-f]{64}$/);
  for (const triple of RELEASE_TRIPLES) assert.ok(lockEntry(LOCK.mihomo, triple).asset.startsWith("mihomo-"));
  assert.throws(() => lockEntry(LOCK.mihomo, "riscv64-unknown-linux-gnu"), /no pinned mihomo build/);
  assert.throws(() => lockEntry({ ...LOCK.mihomo, targets: { x: { asset: "a", sha256: "nothex" } } }, "x"), /malformed/);
});

test("sidecar names follow the Tauri externalBin convention", () => {
  assert.equal(sidecarName("mihomo", "aarch64-apple-darwin"), "mihomo-aarch64-apple-darwin");
  assert.equal(sidecarName("clearpath-helper", "x86_64-pc-windows-msvc"), "clearpath-helper-x86_64-pc-windows-msvc.exe");
  assert.equal(
    assetUrl(LOCK.mihomo, "a.gz"),
    `https://github.com/MetaCubeX/mihomo/releases/download/${LOCK.mihomo.version}/a.gz`
  );
  assert.equal(sha256(Buffer.from("")), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
});

test("arguments are strict", () => {
  assert.deepEqual(parseArgs(["--target", "x86_64-apple-darwin", "--dev"]), { target: "x86_64-apple-darwin", dev: true, skipHelper: false });
  assert.deepEqual(parseArgs(["--target=", "--skip-helper"]), { target: null, dev: false, skipHelper: true });
  assert.throws(() => parseArgs(["--release"]), /unknown argument/);
});

test("Windows extraction uses the system bsdtar, not Git Bash's GNU tar", () => {
  assert.equal(tarCommand("win32", { SystemRoot: "C:\\Windows" }), "C:\\Windows\\System32\\tar.exe");
  assert.equal(tarCommand("win32", {}), "C:\\Windows\\System32\\tar.exe");
  assert.equal(tarCommand("darwin", {}), "tar");
});
