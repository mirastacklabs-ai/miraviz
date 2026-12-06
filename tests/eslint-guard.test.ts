// P5 (D-92): the "no ambient inputs" lint rules are active for every render-path package and catch the known bypasses.
import { ESLint } from "eslint";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES = [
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
];
const eslint = new ESLint({ cwd: ROOT });
const lint = async (pkg: string, code: string) => {
  const [r] = await eslint.lintText(code, {
    filePath: join(ROOT, "packages", pkg, "src", "zz-guard.ts"),
  });
  return (r?.messages ?? []).filter((m) => m.ruleId?.startsWith("no-restricted"));
};

describe("ambient-input lint rules", () => {
  it.each(PACKAGES)("are active in packages/%s/src", async (pkg) => {
    expect((await lint(pkg, "export const a = Date.now();\n")).length).toBeGreaterThan(0);
  });

  const BAD: Array<[string, string]> = [
    ["Date.now", "export const a = Date.now();"],
    ["Date['now']", "export const a = Date['now']();"],
    ["globalThis.Date.now", "export const a = globalThis.Date.now();"],
    ["const {now} = Date", "const { now } = Date;\nexport const a = now();"],
    ["new Date()", "export const a = new Date();"],
    ["new Date(undefined)", "export const a = new Date(undefined);"],
    ["new Date(void 0)", "export const a = new Date(void 0);"],
    ["new Date(y, m, d)", "export const a = new Date(2024, 1, 1);"],
    ["Date.parse", "export const a = Date.parse('2024-01-01T00:00:00');"],
    ["Math.random", "export const a = Math.random();"],
    ["performance.now", "export const a = performance.now();"],
    ["toLocaleString", "export const a = (1).toLocaleString();"],
    ["localeCompare", "export const a = 'a'.localeCompare('b');"],
    ["getDay", "export const a = new Date(0).getDay();"],
    ["getMinutes", "export const a = new Date(0).getMinutes();"],
    ["getSeconds", "export const a = new Date(0).getSeconds();"],
    ["getMilliseconds", "export const a = new Date(0).getMilliseconds();"],
    ["getYear", "export const a = new Date(0).getYear();"],
    ["setHours", "export const a = new Date(0).setHours(1);"],
    ["setFullYear", "export const a = new Date(0).setFullYear(1);"],
    ["process.env", "export const a = process.env['X'];"],
    ["process['env']", "export const a = process['env'];"],
    ["const {env} = process", "const { env } = process;\nexport const a = env;"],
    ["Intl", "export const a = new Intl.NumberFormat();"],
    ["import crypto", "import { randomUUID } from 'crypto';\nexport const a = randomUUID;"],
    [
      "import node:crypto",
      "import { createHash } from 'node:crypto';\nexport const a = createHash;",
    ],
    ["import os", "import { hostname } from 'os';\nexport const a = hostname;"],
    ["import node:os", "import { hostname } from 'node:os';\nexport const a = hostname;"],
  ];
  it.each(BAD)("rejects %s", async (_n, code) => {
    expect((await lint("core", code)).length).toBeGreaterThan(0);
  });

  it("allows explicit-ms Date construction and UTC getters", async () => {
    expect(
      await lint("core", "export const a = new Date(0).getUTCHours() + new Date(5).getTime();"),
    ).toEqual([]);
  });
});
