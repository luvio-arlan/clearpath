#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const windows = {
  tray: ["PopoverHud", "HudPanel", "TrayContextMenu", "LiquidTooltipLayer"],
  main: ["CockpitApp", "ProxyTab", "LiquidTooltipLayer"],
};
const onDemand = ["WifiDoctorTab", "IpCareTab", "RoutingEditor", "RulesPanel"];

// 只沿静态导入求首屏依赖。按最终文件路径去重，避免重复计算两个模块引用的同一份样式。
export function measureStartup(manifest, fileSize) {
  const keys = Object.keys(manifest);
  const entries = keys.filter((key) => manifest[key].isEntry);
  if (entries.length !== 1) throw new Error("expected a single desktop entry");
  const [entry] = entries;
  function closure(start, includeLazy = false) {
    const seen = new Set(start);
    for (const key of seen) {
      if (!Object.hasOwn(manifest, key)) throw new Error(`missing chunk ${key}`);
      for (const dep of manifest[key].imports ?? []) seen.add(dep);
      if (includeLazy) for (const dep of manifest[key].dynamicImports ?? []) seen.add(dep);
    }
    return seen;
  }
  const reachable = closure([entry], true);
  function lazy(name) {
    const found = keys.filter((key) => manifest[key].name === name && manifest[key].isDynamicEntry && reachable.has(key));
    if (found.length !== 1) throw new Error(`keep ${name} reachable as a lazy chunk`);
    return found[0];
  }
  const sizes = new Map();
  function bytes(chunks) {
    const files = new Set();
    for (const key of chunks) {
      const part = manifest[key];
      files.add(part.file);
      for (const file of [...(part.css ?? []), ...(part.assets ?? [])]) files.add(file);
    }
    let total = 0;
    for (const file of files) {
      if (!file) throw new Error("missing asset filename");
      if (!sizes.has(file)) sizes.set(file, fileSize(file));
      const size = sizes.get(file);
      if (!Number.isSafeInteger(size) || size <= 0) throw new Error(`empty or missing asset ${file}`);
      if (/\.(js|css)$/.test(file)) total += size;
    }
    return total;
  }
  const initial = closure([entry]);
  const report = {};
  for (const [window, parts] of Object.entries(windows)) {
    const inWindow = closure([lazy(parts[0])], true);
    for (const name of parts) {
      if (!inWindow.has(lazy(name))) throw new Error(`${window} cannot load ${name} from its own entry`);
      if (initial.has(lazy(name))) throw new Error(`unexpected eager import of ${name}`);
    }
    const startup = closure([entry, ...parts.map(lazy)]);
    for (const other of Object.values(windows).flat()) {
      if (!parts.includes(other) && startup.has(lazy(other))) throw new Error(`unexpected eager import of ${other}`);
    }
    for (const tool of onDemand) {
      if (startup.has(lazy(tool))) throw new Error(`${window} loads ${tool} before use`);
    }
    report[window] = bytes(startup);
  }
  report.total = bytes(keys);
  return report;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = fileURLToPath(new URL("../app/dist/", import.meta.url));
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dist, ".vite/manifest.json"), "utf8"));
    const { tray, main, total } = measureStartup(manifest, (file) => fs.statSync(path.join(dist, file)).size);
    console.log(`startup PASS (tray ${tray}, main ${main}, total JS+CSS ${total} bytes)`);
  } catch (error) {
    console.error(`[STARTUP] ${error.message}\n  Fix: Check the desktop build and lazy imports of both windows.`);
    process.exitCode = 1;
  }
}
