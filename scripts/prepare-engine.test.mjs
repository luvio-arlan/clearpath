import test from "node:test";
import assert from "node:assert/strict";
import { assetUrl, LOCK, lockEntry, parseArgs, sha256, sidecarName, tarCommand } from "./prepare-engine.mjs";

const RELEASE_TRIPLES = ["aarch64-apple-darwin"];

test("every release target has a pinned, well-formed core build", () => {
  assert.match(LOCK.mihomo.version, /^v\d+\.\d+\.\d+$/);
  assert.match(LOCK.mihomo.license.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(LOCK.mihomo.targets), RELEASE_TRIPLES);
  for (const triple of RELEASE_TRIPLES) assert.ok(lockEntry(LOCK.mihomo, triple).asset.startsWith("mihomo-"));
  assert.throws(() => lockEntry(LOCK.mihomo, "riscv64-unknown-linux-gnu"), /no pinned mihomo build/);
  assert.throws(() => lockEntry({ ...LOCK.mihomo, targets: { x: { asset: "a", sha256: "nothex" } } }, "x"), /malformed/);
});

test("sidecar names follow the Tauri externalBin convention", () => {
  assert.equal(sidecarName("mihomo", "aarch64-apple-darwin"), "mihomo-aarch64-apple-darwin");
  assert.equal(sidecarName("clearpath-helper", "x86_64-pc-windows-msvc"), "clearpath-helper-x86_64-pc-windows-msvc.exe");
  assert.equal(assetUrl(LOCK.mihomo, "a.gz"), `https://github.com/MetaCubeX/mihomo/releases/download/${LOCK.mihomo.version}/a.gz`);
  assert.equal(sha256(Buffer.from("")), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
});

test("arguments are strict", () => {
  assert.deepEqual(parseArgs(["--target", "aarch64-apple-darwin", "--dev"]), { target: "aarch64-apple-darwin", dev: true, skipHelper: false });
  assert.deepEqual(parseArgs(["--target=", "--skip-helper"]), { target: null, dev: false, skipHelper: true });
  assert.throws(() => parseArgs(["--release"]), /unknown argument/);
});

test("Windows extraction uses the system bsdtar, not Git Bash's GNU tar", () => {
  assert.equal(tarCommand("win32", { SystemRoot: "C:\\Windows" }), "C:\\Windows\\System32\\tar.exe");
  assert.equal(tarCommand("win32", {}), "C:\\Windows\\System32\\tar.exe");
  assert.equal(tarCommand("darwin", {}), "tar");
});

test("geodata cache is verified even if the cached file is large", async (t) => {
  const { fetchGeodata } = await import("./prepare-engine.mjs");
  const fs = await import("node:fs");
  const path = await import("node:path");
  const os = await import("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clearpath-geo-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const good = Buffer.from("fixture");
  const sha = sha256(good);
  const lock = { ...LOCK.geodata, sha256: { "geoip.metadb": sha, "geosite.dat": sha } };
  fs.writeFileSync(path.join(dir, "geoip.metadb"), Buffer.alloc(120000));
  fs.writeFileSync(path.join(dir, "geosite.dat"), good);
  const get = t.mock.method(globalThis, "fetch", async () => new Response(good));
  await fetchGeodata(dir, path.join(dir, "out"), lock);
  assert.equal(get.mock.callCount(), 1);
  assert.deepEqual(fs.readFileSync(path.join(dir, "out", "geoip.metadb")), good);
});
