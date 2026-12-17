import { createHash, createPublicKey, verify } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { LOCK } from "./prepare-engine.mjs";

const footer =
  "> 已安装用户可在 App 内「设置与更新」或顶部更新胶囊一键验签更新并重启；macOS (Apple Silicon / Intel) 与 Windows (NSIS) 安装包及 SHA256SUMS.txt 见下方 Assets。";
const platforms = [
  ["windows-x86_64", "windows-x86_64-nsis"],
  ["darwin-aarch64", "darwin-aarch64-app"],
  ["darwin-x86_64", "darwin-x86_64-app"],
];

function decode(text, label, length) {
  const bytes = Buffer.from(text ?? "", "base64");
  if (!bytes.length || bytes.toString("base64") !== text || (length && bytes.length !== length)) {
    throw new Error(`Invalid minisign ${label}: malformed base64 or length`);
  }
  return bytes;
}

function lines(text, label, count) {
  const decoded = decode(text.trim(), label)
    .toString("utf8")
    .replace(/\r?\n$/, "")
    .split(/\r?\n/);
  if (decoded.length !== count || !decoded[0].startsWith("untrusted comment: ")) {
    throw new Error(`Invalid minisign ${label} format`);
  }
  return decoded;
}

export async function verifyMinisignSignature({ filePath, sigBase64, pubkeyBase64, expectedVersion }) {
  const key = decode(lines(pubkeyBase64, "public key", 2)[1], "public key packet", 42);
  const [, packet, commentLine, global] = lines(sigBase64, "signature", 4);
  const sig = decode(packet, "signature packet", 74);
  const algorithm = sig.toString("latin1", 0, 2);
  if (key.toString("latin1", 0, 2) !== "Ed" || !["ED", "Ed"].includes(algorithm)) {
    throw new Error(`Unsupported minisign algorithm for ${filePath}`);
  }
  if (!key.subarray(2, 10).equals(sig.subarray(2, 10))) throw new Error(`Key ID mismatch for ${filePath}`);
  if (!commentLine.startsWith("trusted comment: ")) throw new Error(`Missing trusted comment for ${filePath}`);
  const comment = commentLine.slice("trusted comment: ".length);
  const keyObj = createPublicKey({ format: "der", type: "spki", key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key.subarray(10)]) });
  const signature = sig.subarray(10);
  if (!verify(null, Buffer.concat([signature, Buffer.from(comment)]), keyObj, decode(global, "global signature", 64))) {
    throw new Error(`Global signature verification failed for ${filePath}`);
  }
  const versions = [...comment.matchAll(/(?:^|\s)version:(\S*)/g)].map(([, v]) => v);
  if (expectedVersion !== undefined) {
    if (!versions.length || versions.some((v) => v !== expectedVersion)) {
      throw new Error(`Trusted comment version mismatch for ${filePath}: ${versions.join(",") || "<missing>"} (expected ${expectedVersion})`);
    }
  }
  const file = await fs.readFile(filePath);
  const payload = algorithm === "ED" ? createHash("blake2b512").update(file).digest() : file;
  if (!verify(null, payload, keyObj, signature)) throw new Error(`File signature verification failed for ${filePath}`);
}

export function extractReleaseNotes(changelogText, version) {
  const rows = changelogText.split(/\r?\n/);
  const start = rows.findIndex((row) => /^## v(\S+)/.exec(row)?.[1] === version);
  if (start < 0) throw new Error(`Missing CHANGELOG section for v${version}`);
  const body = rows.slice(start + 1);
  const end = body.findIndex((row) => row.startsWith("## v"));
  const notes = body
    .slice(0, end < 0 ? body.length : end)
    .join("\n")
    .replace(/^(?:[^\S\n]*\n)+|(?:\n[^\S\n]*)+$/g, "");
  if (!notes.trim()) throw new Error(`Empty CHANGELOG section for v${version}`);
  return `${notes}\n\n${footer}`;
}

// GitHub 发布页 = 更新日志 + 下载区；App 内更新提示只用 extractReleaseNotes（不含表格与链接）。
export function renderReleasePage(changelogText, version, repo, { notarized = false } = {}) {
  const notes = extractReleaseNotes(changelogText, version).replace(/\n\n> [^\n]*$/, "");
  const url = (name) => `https://github.com/${repo}/releases/download/v${version}/${name}`;
  const link = (name) => `[${name}](${url(name)})`;
  return [
    notes,
    "",
    "---",
    "",
    "### 下载",
    "",
    "| 系统 | 安装包 | 要求 |",
    "| :--- | :--- | :--- |",
    `| macOS · Apple 芯片 | ${link(`Clearpath_${version}_aarch64.dmg`)} | macOS 12 及以上 |`,
    `| macOS · Intel 芯片 | ${link(`Clearpath_${version}_x64.dmg`)} | macOS 12 及以上 |`,
    `| Windows · x64 | ${link(`Clearpath_${version}_x64-setup.exe`)} | Windows 10 / 11 |`,
    "",
    "- **已安装用户**：在 App 内「设置与更新」或顶部更新胶囊一键更新，更新包经签名校验后自动重启，无需重新下载。",
    notarized
      ? "- **签名状态**：macOS 安装包已用 Developer ID 签名并经 Apple 公证；Windows 安装包未做代码签名，若出现 SmartScreen 提示，点击「更多信息 → 仍要运行」。"
      : "- **签名状态**：macOS 安装包**未经 Apple 公证**，Windows 安装包**未做代码签名**；完整性由 Ed25519 更新签名与下方 SHA-256 保证。首次打开时，macOS 前往「系统设置 → 隐私与安全性」点击「仍要打开」，Windows 在 SmartScreen 提示中点击「更多信息 → 仍要运行」。",
    `- **校验完整性**：全部安装包的 SHA-256 见 [SHA256SUMS.txt](${url("SHA256SUMS.txt")})，macOS 可在下载目录运行 \`shasum -a 256 -c SHA256SUMS.txt --ignore-missing\` 核对。`,
  ].join("\n");
}

export async function assembleRelease({
  version,
  repo,
  bundlesDir,
  outDir,
  pubkeyBase64,
  changelogPath = "CHANGELOG.md",
  pubDate = new Date().toISOString(),
  notarized = false,
}) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Invalid release version: ${version}`);
  const dmgs = ["aarch64", "x64"].map((arch) => `Clearpath_${version}_${arch}.dmg`);
  const updates = [`Clearpath_${version}_x64-setup.exe`, "Clearpath_aarch64.app.tar.gz", "Clearpath_x64.app.tar.gz"];
  const required = [...dmgs, ...updates, ...updates.map((name) => `${name}.sig`)];
  const sources = new Map();
  for (const entry of await fs.readdir(bundlesDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !required.includes(entry.name)) continue;
    if (sources.has(entry.name)) throw new Error(`Duplicate release artifact: ${entry.name}`);
    sources.set(entry.name, path.join(entry.parentPath, entry.name));
  }
  for (const name of required) {
    if (!sources.has(name)) throw new Error(`Missing release artifact: ${name}`);
  }
  const changelog = await fs.readFile(changelogPath, "utf8");
  const notes = extractReleaseNotes(changelog, version);
  const manifest = { version, notes, pub_date: pubDate, platforms: {}, geodata: LOCK.geodata };
  await fs.mkdir(path.dirname(outDir), { recursive: true });
  const stage = await fs.mkdtemp(`${path.resolve(outDir)}.stage-`);
  try {
    for (const [name, source] of sources) {
      const copy = path.join(stage, name);
      await fs.copyFile(source, copy);
      if (!(await fs.stat(copy)).size) throw new Error(`Empty release artifact: ${name}`);
    }
    for (const [index, name] of updates.entries()) {
      const signature = (await fs.readFile(path.join(stage, `${name}.sig`), "utf8")).trim();
      await verifyMinisignSignature({ filePath: path.join(stage, name), sigBase64: signature, pubkeyBase64, expectedVersion: version });
      const url = `https://github.com/${repo}/releases/download/v${version}/${name}`;
      for (const platform of platforms[index]) manifest.platforms[platform] = { signature, url };
    }
    const sums = [];
    for (const name of [...dmgs, ...updates].sort()) {
      const hash = createHash("sha256")
        .update(await fs.readFile(path.join(stage, name)))
        .digest("hex");
      sums.push(`${hash}  ${name}`);
    }
    await fs.writeFile(path.join(stage, "SHA256SUMS.txt"), `${sums.join("\n")}\n`);
    await fs.writeFile(path.join(stage, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    await fs.writeFile(path.join(stage, "release-notes.md"), `${renderReleasePage(changelog, version, repo, { notarized })}\n`);
    await fs.rename(stage, outDir);
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

// releases/latest/download 的重定向与 latest.json 有 CDN 缓存，转正后常要一两分钟才指向新版（v7.2.3 等 32 秒不够而判红）。
export const LIVE_RETRY = { retries: 12, delayMs: 4000, maxDelayMs: 30000 };

/** 第 attempt 次重试前的等待：从 delayMs 起翻倍，封顶 maxDelayMs。 */
export function backoffDelay(attempt, delayMs, maxDelayMs) {
  return Math.min(maxDelayMs, delayMs * 2 ** attempt);
}

export async function verifyLiveRelease({
  url = "https://github.com/luvio-arlan/clearpath/releases/latest/download/latest.json",
  expectedVersion,
  expectedSha256Url,
  retries = LIVE_RETRY.retries,
  delayMs = LIVE_RETRY.delayMs,
  maxDelayMs = LIVE_RETRY.maxDelayMs,
}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
      const manifest = await response.json();
      if (manifest.version !== expectedVersion) throw new Error(`Live version ${manifest.version}; expected ${expectedVersion}`);
      const urls = new Set(expectedSha256Url ? [expectedSha256Url] : []);
      for (const key of platforms.flat()) {
        const asset = manifest.platforms?.[key];
        if (typeof asset?.signature !== "string" || !asset.signature.trim() || !/^https:\/\//.test(asset.url)) {
          throw new Error(`Invalid live platform entry: ${key}`);
        }
        urls.add(asset.url);
      }
      await Promise.all(
        [...urls].map(async (asset) => {
          const head = await fetch(asset, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(30000) });
          if (head.status !== 200 || !(Number(head.headers.get("content-length")) > 0)) {
            throw new Error(`Live asset missing or empty: ${asset} (HTTP ${head.status})`);
          }
        }),
      );
      return;
    } catch (error) {
      if (attempt >= retries) throw error;
      const wait = backoffDelay(attempt, delayMs, maxDelayMs);
      console.warn(`live check ${attempt + 1}/${retries}: ${error.message}; retrying in ${wait / 1000}s`);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

async function main([command, ...args]) {
  const { values } = parseArgs({
    args,
    options: {
      ...Object.fromEntries(["version", "repo", "bundles", "out", "tauri-conf", "changelog"].map((key) => [key, { type: "string" }])),
      notarized: { type: "boolean" },
    },
  });
  const { version, repo } = values;
  if (!version || !repo) throw new Error("Required: --version X.Y.Z --repo owner/repo");
  if (command === "assemble") {
    if (!values.bundles || !values.out) throw new Error("Required: --bundles DIR --out DIR");
    const config = JSON.parse(await fs.readFile(values["tauri-conf"] ?? "app/src-tauri/tauri.conf.json", "utf8"));
    await assembleRelease({
      version,
      repo,
      bundlesDir: values.bundles,
      outDir: values.out,
      pubkeyBase64: config.plugins.updater.pubkey,
      changelogPath: values.changelog,
      notarized: values.notarized ?? false,
    });
  } else if (command === "page") {
    process.stdout.write(
      `${renderReleasePage(await fs.readFile(values.changelog ?? "CHANGELOG.md", "utf8"), version, repo, { notarized: values.notarized ?? false })}\n`,
    );
  } else if (command === "verify-live") {
    const releases = `https://github.com/${repo}/releases`;
    await verifyLiveRelease({
      url: `${releases}/latest/download/latest.json`,
      expectedVersion: version,
      expectedSha256Url: `${releases}/download/v${version}/SHA256SUMS.txt`,
    });
  } else throw new Error("Expected subcommand: assemble, page or verify-live");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
