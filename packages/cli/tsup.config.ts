import { copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { defineConfig } from "tsup";

export default defineConfig({
  entry: { miraviz: "src/main.ts" },
  outDir: "../../plugin/bin",
  format: ["esm"],
  platform: "node",
  target: "node22",
  outExtension: () => ({ js: ".mjs" }),
  noExternal: [/.*/],
  clean: false,
  sourcemap: false,
  dts: false,
  // The PNG rasteriser reads its wasm and fonts at runtime from `assets/` next to the bundle (gitignored output).
  onSuccess: async () => {
    const wasm = createRequire(resolve("../raster/package.json")).resolve(
      "@resvg/resvg-wasm/index_bg.wasm",
    );
    const out = "../../plugin/bin/assets";
    rmSync(out, { recursive: true, force: true });
    mkdirSync(`${out}/fonts`, { recursive: true });
    for (const f of readdirSync("../raster/assets/fonts")) {
      copyFileSync(`../raster/assets/fonts/${f}`, `${out}/fonts/${f}`);
    }
    copyFileSync(wasm, `${out}/resvg.wasm`);
  },
});
