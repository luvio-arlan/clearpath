import { build } from "vite";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import path from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const outDir = path.join(root, "node_modules/.vite/clearpath-qa");
await build({
  root,
  configFile: false,
  publicDir: false,
  logLevel: "error",
  esbuild: { jsx: "automatic" },
  build: { target: "node22", ssr: path.join(root, "qa/render.jsx"), outDir, emptyOutDir: true },
});
for (const state of ["on", "off", "empty"]) {
  execFileSync(process.execPath, [path.join(outDir, "render.js"), state], { stdio: "inherit" });
}
