import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BIN_DIR, LOCK, exeSuffix, sha256, sidecarName } from "./prepare-engine.mjs";

export function verifyResources(root, target, binaries = BIN_DIR) {
  const windows = target.includes("windows");
  const executables = windows ? root : path.join(root, "Contents/MacOS");
  const resources = windows ? root : path.join(root, "Contents/Resources");
  const dir = path.join(resources, "geodata");
  for (const [name, digest] of Object.entries(LOCK.geodata.sha256)) {
    if (sha256(fs.readFileSync(path.join(dir, name))) !== digest) throw new Error(`Invalid bundled ${name}`);
  }
  for (const name of ["mihomo", "clearpath-helper"]) {
    const packaged = fs.readFileSync(path.join(executables, name + exeSuffix(target)));
    const prepared = fs.readFileSync(path.join(binaries, sidecarName(name, target)));
    if (!packaged.length || !packaged.equals(prepared)) throw new Error(`Invalid bundled ${name}`);
  }
  return dir;
}

function verifyBundle(target, archive) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clearpath-bundle-"));
  try {
    const windows = target.includes("windows");
    if (windows) execFileSync("7z", ["x", archive, `-o${tmp}`]);
    else execFileSync("tar", ["-xzf", archive, "-C", tmp]);
    if (!windows) execFileSync("codesign", ["--verify", "--deep", "--strict", path.join(tmp, "Clearpath.app")], { stdio: "inherit" });
    const dir = verifyResources(windows ? tmp : path.join(tmp, "Clearpath.app"), target);
    const test = "composed_geosite_tags_exist_in_bundled_geodata";
    const output = execFileSync("cargo", ["test", "--locked", "--manifest-path", "app/src-tauri/Cargo.toml", "--test", "invariants", test, "--", "--exact"], {
      env: { ...process.env, CLEARPATH_GEODATA_DIR: dir },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    });
    if (!output.includes("1 passed")) throw new Error(`Did not run ${test}`);
    console.log(`Verified ${target} sidecars, geodata hashes and composed tags`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyBundle(process.argv[2], process.argv[3]);
}
