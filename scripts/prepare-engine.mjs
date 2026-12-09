#!/usr/bin/env node
// Fetches the pinned mihomo release (SHA-256 verified against scripts/engine-lock.json), builds
// clearpath-helper with that digest baked in, and stages both as Tauri sidecars in
// app/src-tauri/binaries/. `--dev` also places them next to the debug app for `tauri dev`.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TAURI_DIR = path.join(ROOT, "app/src-tauri");
export const BIN_DIR = path.join(TAURI_DIR, "binaries");
export const LOCK = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/engine-lock.json"), "utf8"));

export const exeSuffix = (triple) => (triple.includes("windows") ? ".exe" : "");
/** Tauri resolves `externalBin` entries as `<name>-<target triple>[.exe]`. */
export const sidecarName = (name, triple) => `${name}-${triple}${exeSuffix(triple)}`;
export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
export const assetUrl = (lock, asset) => `${lock.source}/releases/download/${lock.version}/${asset}`;

export function parseArgs(argv) {
  const opts = { target: null, dev: false, skipHelper: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dev") opts.dev = true;
    else if (arg === "--skip-helper") opts.skipHelper = true;
    else if (arg === "--target") opts.target = argv[++i] || null;
    else if (arg.startsWith("--target=")) opts.target = arg.slice(9) || null;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return opts;
}

export function lockEntry(lock, triple) {
  const entry = lock.targets[triple];
  if (!entry) throw new Error(`no pinned mihomo build for ${triple} (have: ${Object.keys(lock.targets).join(", ")})`);
  if (!/^[0-9a-f]{64}$/.test(entry.sha256) || !entry.asset.includes(lock.version)) {
    throw new Error(`engine-lock.json entry for ${triple} is malformed`);
  }
  return entry;
}

const hostTriple = () => /host: (\S+)/.exec(execFileSync("rustc", ["-vV"], { encoding: "utf8" }))?.[1] ?? "";

async function fetchVerified(url, expected, cacheFile) {
  if (fs.existsSync(cacheFile)) {
    const cached = fs.readFileSync(cacheFile);
    if (sha256(cached) === expected) return cached;
  }
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`download failed (${res.status}): ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const actual = sha256(buf);
  if (actual !== expected) throw new Error(`SHA-256 mismatch for ${url}\n  expected ${expected}\n  actual   ${actual}`);
  fs.writeFileSync(cacheFile, buf);
  return buf;
}

function extractCore(asset, archive, cacheDir) {
  if (asset.endsWith(".gz")) return gunzipSync(archive);
  if (!asset.endsWith(".zip")) throw new Error(`unsupported archive: ${asset}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clearpath-core-"));
  try {
    execFileSync("tar", ["-xf", path.join(cacheDir, asset), "-C", dir]);
    const exes = fs.readdirSync(dir).filter((f) => f.endsWith(".exe"));
    if (exes.length !== 1) throw new Error(`expected one .exe in ${asset}, found ${exes.length}`);
    return fs.readFileSync(path.join(dir, exes[0]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function place(src, dest) {
  fs.copyFileSync(src, dest);
  fs.chmodSync(dest, 0o755);
}

const GEODATA_BASE = "https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest";
const GEODATA_ASSETS = ["geoip.metadb", "geosite.dat"];

async function fetchGeodata(cacheDir) {
  const outDir = path.join(BIN_DIR, "geodata");
  fs.mkdirSync(outDir, { recursive: true });
  for (const name of GEODATA_ASSETS) {
    const cached = path.join(cacheDir, name);
    const dest = path.join(outDir, name);
    if (fs.existsSync(cached) && fs.statSync(cached).size > 100_000) {
      fs.copyFileSync(cached, dest);
      continue;
    }
    const sumRes = await fetch(`${GEODATA_BASE}/${name}.sha256sum`, { redirect: "follow" });
    if (!sumRes.ok) throw new Error(`download failed (${sumRes.status}): ${name}.sha256sum`);
    const expected = (await sumRes.text()).trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error(`invalid sha256sum for ${name}`);
    const buf = await fetchVerified(`${GEODATA_BASE}/${name}`, expected, cached);
    fs.writeFileSync(dest, buf);
    console.log(`geodata ${name} → binaries/geodata/${name} (${(buf.length / 1024 / 1024).toFixed(1)} MiB)`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const triple = opts.target || hostTriple();
  const core = LOCK.mihomo;
  const entry = lockEntry(core, triple);
  const cacheDir = path.join(BIN_DIR, ".cache");
  fs.mkdirSync(cacheDir, { recursive: true });

  const archive = await fetchVerified(assetUrl(core, entry.asset), entry.sha256, path.join(cacheDir, entry.asset));
  const coreOut = path.join(BIN_DIR, sidecarName("mihomo", triple));
  fs.writeFileSync(coreOut, extractCore(entry.asset, archive, cacheDir), { mode: 0o755 });
  const license = await fetchVerified(core.license.url, core.license.sha256, path.join(cacheDir, "LICENSE-mihomo"));
  fs.writeFileSync(path.join(BIN_DIR, "LICENSE-mihomo"), license);
  await fetchGeodata(cacheDir);
  console.log(`mihomo ${core.version} → ${path.relative(ROOT, coreOut)} (sha256 ${sha256(fs.readFileSync(coreOut))})`);

  if (opts.skipHelper) return;
  const cargoArgs = ["build", "-p", "clearpath-helper", "--target", triple, ...(opts.dev ? [] : ["--release"])];
  execFileSync("cargo", cargoArgs, { cwd: TAURI_DIR, stdio: "inherit" });
  const built = path.join(TAURI_DIR, "target", triple, opts.dev ? "debug" : "release", `clearpath-helper${exeSuffix(triple)}`);
  place(built, path.join(BIN_DIR, sidecarName("clearpath-helper", triple)));
  console.log(`clearpath-helper → binaries/${sidecarName("clearpath-helper", triple)}`);

  if (opts.dev) {
    const debugDir = path.join(TAURI_DIR, "target/debug");
    fs.mkdirSync(debugDir, { recursive: true });
    place(built, path.join(debugDir, `clearpath-helper${exeSuffix(triple)}`));
    place(coreOut, path.join(debugDir, `mihomo${exeSuffix(triple)}`));
    const devGeo = path.join(debugDir, "geodata");
    fs.mkdirSync(devGeo, { recursive: true });
    for (const name of GEODATA_ASSETS) {
      const src = path.join(BIN_DIR, "geodata", name);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(devGeo, name));
    }
    console.log("dev sidecars placed next to target/debug/clearpath");
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`prepare-engine: ${err.message}`);
    process.exit(1);
  });
}
