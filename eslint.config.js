import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "plugin/bin/miraviz.mjs",
      "coverage/**",
      "packages/render-echarts/src/bundle/*.generated.ts",
      "packages/html/src/generated/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Build scripts (esbuild) run in containers by `pnpm build:*`.
    files: ["packages/*/scripts/**/*.mjs"],
    languageOptions: {
      globals: { console: "readonly", process: "readonly" },
    },
  },
  {
    // Node ESM scripts run in containers by scripts/it.sh (P11).
    files: ["tests/integration/**/*.mjs"],
    languageOptions: {
      globals: Object.fromEntries(
        [
          "console",
          "process",
          "fetch",
          "Buffer",
          "URLSearchParams",
          "FormData",
          "Blob",
          "setTimeout",
        ].map((n) => [n, "readonly"]),
      ),
    },
  },
);
