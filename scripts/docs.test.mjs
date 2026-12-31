import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("..", import.meta.url));
const sources = ["README.md", "AGENTS.md", "SKILL.md", "llms.txt", "THIRD_PARTY_NOTICES.md"];
for (const dir of ["docs", "references"]) {
  for (const name of readdirSync(join(root, dir), { recursive: true })) {
    if (name.endsWith(".md")) sources.push(join(dir, name));
  }
}
const read = (path) => readFileSync(path, "utf8").replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, "");
function headings(path) {
  const text = read(path);
  const anchors = new Set(Array.from(text.matchAll(/<a (?:name|id)="([^"]+)"/g), (match) => match[1]));
  for (const [, title] of text.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const base = title
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "")
      .replaceAll(" ", "-");
    let id = base;
    for (let n = 1; anchors.has(id); n++) id = `${base}-${n}`;
    anchors.add(id);
  }
  return anchors;
}

test("current handbook links, images and local headings resolve", () => {
  const broken = [];
  const cache = new Map();
  for (const path of sources) {
    const file = join(root, path);
    for (const [, target] of read(file).matchAll(/\[[^\]\n]*\]\(([^)\s]+)\)/g)) {
      if (/^([a-z][a-z\d+.-]*:|\/\/)/i.test(target)) continue;
      const [link, fragment] = target.split("#");
      const dest = link ? resolve(dirname(file), decodeURIComponent(link)) : file;
      if (!existsSync(dest)) {
        broken.push(`${path} → ${target}`);
      } else if (fragment && dest.endsWith(".md")) {
        if (!cache.has(dest)) cache.set(dest, headings(dest));
        if (!cache.get(dest).has(decodeURIComponent(fragment))) broken.push(`${path} → ${target}`);
      }
    }
  }
  assert.deepEqual(broken, []);
});
