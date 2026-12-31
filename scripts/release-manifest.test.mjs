import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  assembleRelease,
  backoffDelay,
  extractReleaseNotes,
  LIVE_RETRY,
  releaseHeadingIndex,
  renderReleasePage,
  verifyLiveRelease,
  verifyMinisignSignature,
} from "./release-manifest.mjs";
import { LOCK } from "./prepare-engine.mjs";

const version = "1.2.3";
const repo = "example/clearpath";
const binaries = ["Clearpath_1.2.3_aarch64.dmg", "Clearpath_aarch64.app.tar.gz"];
const update = binaries[1];
const platforms = { "darwin-aarch64": update, "darwin-aarch64-app": update };
const b64 = (value) => Buffer.from(value).toString("base64");

async function fixture(t, commentVersion = version, algorithm = "ED") {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "clearpath-release-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const bundlesDir = path.join(root, "bundles");
  const platformDir = path.join(bundlesDir, "runner");
  await fs.mkdir(platformDir, { recursive: true });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const keyId = randomBytes(8);
  const raw = publicKey.export({ type: "spki", format: "der" }).subarray(-32);
  const packet = (alg, bytes) => b64(Buffer.concat([Buffer.from(alg), keyId, bytes]));
  const pubkeyBase64 = b64(`untrusted comment: test key\n${packet("Ed", raw)}\n`);
  const comment = `timestamp:1\tversion:${commentVersion}`;
  const signatures = {};
  for (const name of binaries) {
    const file = Buffer.from(name);
    await fs.writeFile(path.join(platformDir, name), file);
    if (name.endsWith(".dmg")) continue;
    const payload = algorithm === "ED" ? createHash("blake2b512").update(file).digest() : file;
    const sig = sign(null, payload, privateKey);
    const global = sign(null, Buffer.concat([sig, Buffer.from(comment)]), privateKey);
    signatures[name] = b64(`untrusted comment: test\n${packet(algorithm, sig)}\ntrusted comment: ${comment}\n${b64(global)}\n`);
    await fs.writeFile(path.join(platformDir, `${name}.sig`), `${signatures[name]}\n`);
  }
  const changelogPath = path.join(root, "CHANGELOG.md");
  await fs.writeFile(changelogPath, "## v1.2.30\nFuture\n## v1.2.3 — today\n\nNotes\n\n## v1.2.2\nPrevious\n");
  const options = { version, repo, bundlesDir, outDir: path.join(root, "out"), pubkeyBase64, changelogPath, pubDate: "2026-01-02T00:00:00Z" };
  return { options, platformDir, signatures };
}

test("release preparation and validation require an exact heading and nonempty notes", () => {
  const other = ["## v1.2.30", "Later", "## v1.2.3-rc.1", "Preview", "See ## v1.2.3"];
  assert.equal(releaseHeadingIndex(other, version), -1);
  assert.throws(() => extractReleaseNotes(other.join("\n"), version), /Missing/);
  assert.throws(() => extractReleaseNotes("## v1.2.3\n\n## v1.2.2\nPrevious", version), /Empty/);
  assert.equal(releaseHeadingIndex([...other, "## v1.2.3 — today"], version), other.length);
});

test("T1: verified release has exact assets, two Apple Silicon updater aliases, checksums and release notes", async (t) => {
  const { options, signatures } = await fixture(t);
  await assembleRelease(options);
  const read = (name) => fs.readFile(path.join(options.outDir, name), "utf8");
  const manifest = JSON.parse(await read("latest.json"));
  assert.equal(manifest.version, version);
  assert.doesNotMatch(await read("release-notes.md"), /x64|Intel|Windows|NSIS/);
  assert.equal(manifest.pub_date, options.pubDate);
  assert.deepEqual(manifest.geodata, LOCK.geodata);
  assert.deepEqual(Object.keys(manifest.platforms).sort(), Object.keys(platforms).sort());
  for (const [key, name] of Object.entries(platforms)) {
    assert.deepEqual(manifest.platforms[key], { url: `https://github.com/${repo}/releases/download/v${version}/${name}`, signature: signatures[name] });
    assert.equal(await read(`${name}.sig`), `${signatures[name]}\n`);
  }
  assert.match(manifest.notes, /^Notes\n\n> .*SHA256SUMS\.txt 见下方 Assets。$/);
  const page = await read("release-notes.md");
  assert.ok(page.startsWith("Notes\n\n---\n\n### 下载\n") && !page.includes("见下方 Assets"));
  for (const name of [...binaries].filter((n) => /\.(dmg)$/.test(n))) {
    assert.ok(page.includes(`[${name}](https://github.com/${repo}/releases/download/v${version}/${name})`), name);
  }
  assert.ok(page.includes(`(https://github.com/${repo}/releases/download/v${version}/SHA256SUMS.txt)`));
  assert.ok(page.includes("**未经 Apple 公证**"), "unsigned builds must say so on the release page");
  const notarizedPage = renderReleasePage("## v1.2.3\n\nNotes\n", version, repo, { notarized: true });
  assert.ok(notarizedPage.includes("经 Apple 公证") && !notarizedPage.includes("未经 Apple 公证"));
  assert.equal(
    await read("SHA256SUMS.txt"),
    [...binaries]
      .sort()
      .map((name) => `${createHash("sha256").update(name).digest("hex")}  ${name}\n`)
      .join(""),
  );
  for (const name of binaries) assert.equal(await read(name), name);
});

test("T2: one changed Mac update byte fails file verification", async (t) => {
  const { options, platformDir } = await fixture(t);
  await fs.writeFile(path.join(platformDir, update), `X${update.slice(1)}`);
  await assert.rejects(assembleRelease(options), /file signature verification failed/i);
  await assert.rejects(fs.stat(options.outDir), { code: "ENOENT" });
});

test("T2: authenticated but incorrect version is rejected", async (t) => {
  const { options } = await fixture(t, "1.2.2");
  await assert.rejects(assembleRelease(options), /trusted comment version mismatch/i);
});

test("T2: missing Mac archive blocks assembly", async (t) => {
  const { options, platformDir } = await fixture(t);
  await fs.unlink(path.join(platformDir, update));
  await assert.rejects(assembleRelease(options), /Missing release artifact: Clearpath_aarch64\.app\.tar\.gz/);
});

test("T2: legacy Ed signatures verify but an edited trusted comment or missing version fails", async (t) => {
  const { options, platformDir, signatures } = await fixture(t, version, "Ed");
  const input = { filePath: path.join(platformDir, update), pubkeyBase64: options.pubkeyBase64, sigBase64: signatures[update] };
  await verifyMinisignSignature(input);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const keyId = randomBytes(8);
  const raw = publicKey.export({ type: "spki", format: "der" }).subarray(-32);
  const pub = b64(`untrusted comment: test key\n${b64(Buffer.concat([Buffer.from("Ed"), keyId, raw]))}\n`);
  const file = await fs.readFile(input.filePath);
  const sig = sign(null, file, privateKey);
  const global = sign(null, Buffer.concat([sig, Buffer.from("timestamp:1")]), privateKey);
  const noVerSig = b64(`untrusted comment: test\n${b64(Buffer.concat([Buffer.from("Ed"), keyId, sig]))}\ntrusted comment: timestamp:1\n${b64(global)}\n`);
  await assert.rejects(
    verifyMinisignSignature({ filePath: input.filePath, pubkeyBase64: pub, sigBase64: noVerSig, expectedVersion: version }),
    /version mismatch/i,
  );
  input.sigBase64 = b64(Buffer.from(input.sigBase64, "base64").toString().replace("timestamp:1", "timestamp:2"));
  await assert.rejects(verifyMinisignSignature(input), /global signature verification failed/i);
});

test("T1: live check retries stale metadata and checks each distinct asset", async (t) => {
  const entries = Object.fromEntries(Object.entries(platforms).map(([key, name]) => [key, { signature: "sig", url: `https://example.org/${name}` }]));
  let gets = 0;
  const heads = [];
  let length = "10";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options.method !== "HEAD") return Response.json({ version: ++gets === 1 ? "old" : version, platforms: entries });
    heads.push(url);
    return new Response(null, { headers: { "content-length": length } });
  });
  const options = { expectedVersion: version, expectedSha256Url: "https://example.org/SHA256SUMS.txt", delayMs: 0, retries: 1 };
  await verifyLiveRelease(options);
  assert.deepEqual(heads.sort(), [...binaries.slice(1).map((name) => `https://example.org/${name}`), options.expectedSha256Url].sort());
  entries["darwin-unsupported"] = entries["darwin-aarch64"];
  await assert.rejects(verifyLiveRelease({ ...options, retries: 0 }), /Unexpected platform/);
  delete entries["darwin-unsupported"];
  length = "0";
  await assert.rejects(verifyLiveRelease({ ...options, retries: 0 }), /missing or empty/);
});

test("T2 negative-control: live check waits minutes, not seconds, for the release CDN", () => {
  const windowMs = ({ retries, delayMs, maxDelayMs }) =>
    Array.from({ length: retries }, (_, attempt) => backoffDelay(attempt, delayMs, maxDelayMs)).reduce((sum, ms) => sum + ms, 0);
  assert.deepEqual(
    [0, 1, 2, 3, 9].map((attempt) => backoffDelay(attempt, LIVE_RETRY.delayMs, LIVE_RETRY.maxDelayMs)),
    [4000, 8000, 16000, 30000, 30000],
  );
  const total = windowMs(LIVE_RETRY);
  assert.ok(total >= 240_000 && total <= 420_000, `total wait ${total / 1000}s should cover CDN propagation without stalling the job`);
  assert.ok(windowMs({ retries: 8, delayMs: 4000, maxDelayMs: 4000 }) < 240_000, "the v7.2.3 window (8 x 4s) must fail this guard");
});
