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
});
