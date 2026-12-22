// Tauri's identity "-" also signs the nested executables. Keep the pinned
// engine and helper byte-identical and seal only the outer application.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { verifyResources } from "./verify-bundle.mjs";

const [bundle, version] = process.argv.slice(2);
if (!bundle || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Expected a bundle directory and version");
const mac = path.resolve(bundle, "macos");
const app = path.join(mac, "Clearpath.app");
const plist = path.join(app, "Contents/Info.plist");
const read = (key) => execFileSync("plutil", ["-extract", key, "raw", plist], { encoding: "utf8" }).trim();
if (read("CFBundleShortVersionString") !== version || read("CFBundleIdentifier") !== "dev.luvio.native-isp-cockpit") {
  throw new Error("Unexpected application or version");
}
execFileSync("codesign", ["--force", "--sign", "-", "--timestamp=none", app], { stdio: "inherit" });
execFileSync("codesign", ["--verify", "--deep", "--strict", app]);
verifyResources(app, "aarch64-apple-darwin");
execFileSync("tar", ["-czf", "Clearpath.app.tar.gz", "Clearpath.app"], { cwd: mac, env: { ...process.env, COPYFILE_DISABLE: "1" } });
const dmg = path.resolve(bundle, "dmg", `Clearpath_${version}_aarch64.dmg`);
fs.mkdirSync(path.dirname(dmg), { recursive: true });
const stage = fs.mkdtempSync(path.join(os.tmpdir(), "clearpath-image-"));
try {
  execFileSync("ditto", [app, path.join(stage, "Clearpath.app")]);
  fs.symlinkSync("/Applications", path.join(stage, "Applications"));
  execFileSync("hdiutil", ["create", "-ov", "-volname", "Clearpath", "-srcfolder", stage, "-fs", "HFS+", "-format", "UDZO", "-imagekey", "zlib-level=9", dmg], {
    stdio: "inherit",
  });
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
