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
    // contracts §11 / D-92: no ambient inputs (clock, randomness, locale, environment) in render-path sources.
    // Clock use goes through PipelineDeps.clock (fetch and live only).
    files: [
      "packages/{core,adapters,transform,profile,snapshot,themes,render-echarts,render-flame,render-trace,html,raster}/src/**/*.ts",
    ],
    ignores: [
      "packages/html/src/generated/**",
      "packages/render-echarts/src/bundle/*.generated.ts",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: "argument-less new Date() reads the clock (plan §10.3)",
        },
        {
          selector: "CallExpression[callee.name='Date']",
          message: "Date() reads the clock (plan §10.3)",
        },
        {
          selector: "Identifier[name='Intl']",
          message: "Intl is locale and timezone dependent (plan §10.3)",
        },
        {
          selector: "MemberExpression[object.name='process'][property.name='env']",
          message: "process.env is an ambient input (plan §10.3)",
        },
        {
          selector: "MemberExpression[object.name='crypto']",
          message: "crypto is random (plan §10.3); use fnv1a32 for hashes",
        },
        {
          selector: "MemberExpression[object.name='os']",
          message: "os leaks host details (plan §10.3)",
        },
      ],
      "no-restricted-properties": [
        "error",
        { object: "Date", property: "now", message: "Date.now() reads the clock (plan §10.3)" },
        { object: "Math", property: "random", message: "Math.random() is random (plan §10.3)" },
        {
          object: "performance",
          property: "now",
          message: "performance.now() reads the clock (plan §10.3)",
        },
        { property: "toLocaleString", message: "locale dependent (plan §10.3)" },
        { property: "toLocaleDateString", message: "locale dependent (plan §10.3)" },
        { property: "toLocaleTimeString", message: "locale dependent (plan §10.3)" },
        { property: "toLocaleUpperCase", message: "locale dependent (plan §10.3)" },
        { property: "toLocaleLowerCase", message: "locale dependent (plan §10.3)" },
        {
          property: "localeCompare",
          message: "locale dependent; compare by UTF-16 code units (plan §10.3)",
        },
        { property: "toTimeString", message: "timezone dependent (plan §10.3)" },
        { property: "toDateString", message: "timezone dependent (plan §10.3)" },
        { property: "getTimezoneOffset", message: "timezone dependent (plan §10.3)" },
        { property: "getFullYear", message: "local time; use getUTC* (plan §10.3)" },
        { property: "getMonth", message: "local time; use getUTC* (plan §10.3)" },
        { property: "getDate", message: "local time; use getUTC* (plan §10.3)" },
        { property: "getHours", message: "local time; use getUTC* (plan §10.3)" },
      ],
    },
  },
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
