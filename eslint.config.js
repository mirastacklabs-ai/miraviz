import js from "@eslint/js";
import tseslint from "typescript-eslint";

const RENDER_PATH = [
  "core",
  "adapters",
  "transform",
  "profile",
  "snapshot",
  "themes",
  "render-echarts",
  "render-flame",
  "render-trace",
  "html",
  "raster",
].map((p) => `packages/${p}/src/**/*.ts`);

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
    files: RENDER_PATH,
    ignores: [
      "packages/html/src/generated/**",
      "packages/render-echarts/src/bundle/*.generated.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: ["crypto", "node:crypto", "os", "node:os"].map((name) => ({
            name,
            message: `${name} is random or host dependent (plan §10.3)`,
          })),
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: "argument-less new Date() reads the clock (plan §10.3)",
        },
        {
          selector: "NewExpression[callee.name='Date'][arguments.length>1]",
          message: "new Date(y, m, ...) is local time; use Date.UTC (plan §10.3)",
        },
        {
          selector: "NewExpression[callee.name='Date'] > Identifier.arguments[name='undefined']",
          message: "new Date(undefined) is invalid; pass an explicit ms value (plan §10.3)",
        },
        {
          selector:
            "NewExpression[callee.name='Date'] > UnaryExpression.arguments[operator='void']",
          message: "new Date(void 0) is invalid; pass an explicit ms value (plan §10.3)",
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
          selector: "MemberExpression[object.name='globalThis']",
          message: "globalThis member access can hide a banned global (plan §10.3)",
        },
        {
          selector:
            "VariableDeclarator[init.name=/^(Date|Math|process|performance|crypto)$/] > ObjectPattern",
          message: "destructuring a banned global hides the call (plan §10.3)",
        },
        {
          selector: "MemberExpression[object.name='process'][property.name='env']",
          message: "process.env is an ambient input (plan §10.3)",
        },
        {
          selector: "MemberExpression[object.name='process'][property.value='env']",
          message: "process.env is an ambient input (plan §10.3)",
        },
        {
          selector: "MemberExpression[object.name='crypto']",
          message: "crypto is random (plan §10.3); use fnv1a32 for hashes",
        },
      ],
      "no-restricted-properties": [
        "error",
        ...[
          ["Date", "now", "reads the clock"],
          ["Date", "parse", "reads zone-less text as local time; use the zone-safe helper"],
          ["Math", "random", "is random"],
          ["performance", "now", "reads the clock"],
        ].map(([object, property, why]) => ({
          object,
          property,
          message: `${object}.${property}() ${why} (plan §10.3)`,
        })),
        ...[
          "toLocaleString",
          "toLocaleDateString",
          "toLocaleTimeString",
          "toLocaleUpperCase",
          "toLocaleLowerCase",
          "localeCompare",
          "toTimeString",
          "toDateString",
          "getTimezoneOffset",
          "getYear",
          "getFullYear",
          "getMonth",
          "getDate",
          "getDay",
          "getHours",
          "getMinutes",
          "getSeconds",
          "getMilliseconds",
          "setYear",
          "setFullYear",
          "setMonth",
          "setDate",
          "setHours",
          "setMinutes",
          "setSeconds",
          "setMilliseconds",
        ].map((property) => ({
          property,
          message: `${property} is locale or local-time dependent; use getUTC*/setUTC* (plan §10.3)`,
        })),
      ],
    },
  },
  {
    // Browser bootstrap code runs in the page, not in the render path (validates user-typed ISO times).
    files: ["packages/html/src/browser/**/*.ts"],
    rules: { "no-restricted-properties": "off", "no-restricted-syntax": "off" },
  },
  {
    // Build scripts (esbuild) run in containers by `pnpm build:*`.
    files: ["packages/*/scripts/**/*.mjs", "scripts/*.mjs"],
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
