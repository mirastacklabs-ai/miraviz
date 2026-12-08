// C5 (D-161): every third-party package inlined into the CLI bundle is listed, with its version, in THIRD_PARTY_NOTICES.md.
// The set comes from the bundle itself: esbuild marks each inlined module with a `// ...node_modules/.pnpm/<id>/node_modules/<pkg>/` comment.
// The two browser bundles the CLI inlines as strings (the ECharts bundle and the page bootstraps) carry no module comments, so
// their inputs come from an esbuild metafile of the same build (review Q09).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs build script without types
import { echartsBundleInputs } from "../packages/render-echarts/scripts/bundle.mjs";
// @ts-expect-error plain .mjs build script without types
import { browserScriptInputs } from "../packages/html/scripts/browser.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE = join(ROOT, "plugin/bin/miraviz.mjs");
const notices = readFileSync(join(ROOT, "THIRD_PARTY_NOTICES.md"), "utf8");
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
const PNPM_PATH = /node_modules\/\.pnpm\/([^/\n]+)\/node_modules\/((?:@[^/\n]+\/)?[^/\n]+)\//;

/** `name@version` of every package among `paths`; `unparsed` holds each `node_modules/` path that is not a `.pnpm/<id>/` one. */
export function packagesFromPaths(paths: string[]): { packages: string[]; unparsed: string[] } {
  const found = new Set<string>();
  const unparsed: string[] = [];
  for (const p of paths) {
    if (!p.includes("node_modules/")) continue;
    const m = PNPM_PATH.exec(p);
    if (!m) {
      unparsed.push(p);
      continue;
    }
    const dirName = m[1] as string;
    const name = m[2] as string;
    // pnpm dir names are `<name with / as +>@<version>[_peer...]`.
    if (!dirName.startsWith(`${name.replace("/", "+")}@`)) {
      unparsed.push(p);
      continue;
    }
    found.add(`${name}@${dirName.slice(name.length + 1).split("_")[0]}`);
  }
  return { packages: [...found].sort(), unparsed };
}

/** The module-comment lines of an esbuild bundle (`// <path>`). */
export const moduleComments = (bundleText: string): string[] =>
  [...bundleText.matchAll(/^\/\/ ([^\n]*)$/gm)].map((m) => m[1] as string);

/** The packages `pkgs` (`name@version`) that have no `| name | version |` row in the notices. */
function unlisted(pkgs: string[]): string[] {
  return pkgs.filter((p) => {
    const at = p.lastIndexOf("@");
    const row = `\\|\\s*${escapeRe(p.slice(0, at))}\\s*\\|\\s*${escapeRe(p.slice(at + 1))}\\s*\\|`;
    return !new RegExp(row).test(notices);
  });
}

describe("THIRD_PARTY_NOTICES.md", () => {
  it("lists every package inlined in the bundle, with its version", () => {
    expect(existsSync(BUNDLE), "build first: scripts/dev.sh build").toBe(true);
    const { packages: pkgs, unparsed } = packagesFromPaths(
      moduleComments(readFileSync(BUNDLE, "utf8")),
    );
    // Every node_modules module comment is understood (a layout change must not hide a package).
    expect(unparsed).toEqual([]);
    // The extraction really sees the dependency graph (guards against a silent regex miss).
    for (const must of ["echarts", "zrender", "ajv", "tslib", "fast-uri"]) {
      expect(
        pkgs.some((p) => p.startsWith(`${must}@`)),
        must,
      ).toBe(true);
    }
    expect(unlisted(pkgs)).toEqual([]);
  });

  it("lists every package inlined in the browser bundles (ECharts bundle, page bootstraps)", async () => {
    const echarts = packagesFromPaths(await echartsBundleInputs());
    const browser = packagesFromPaths(await browserScriptInputs());
    expect(echarts.unparsed).toEqual([]);
    expect(browser.unparsed).toEqual([]);
    for (const must of ["echarts", "zrender", "tslib"]) {
      expect(
        echarts.packages.some((p) => p.startsWith(`${must}@`)),
        must,
      ).toBe(true);
    }
    expect(unlisted([...echarts.packages, ...browser.packages])).toEqual([]);
  });

  it("escapes package names and rejects unknown node_modules layouts", () => {
    expect(
      packagesFromPaths([
        "../../node_modules/.pnpm/@resvg+resvg-wasm@2.6.2/node_modules/@resvg/resvg-wasm/index.mjs",
        "../../node_modules/.pnpm/ajv@8.20.0_x@1/node_modules/ajv/dist/ajv.js",
        "src/main.ts",
        "../../node_modules/ajv/dist/ajv.js",
      ]),
    ).toEqual({
      packages: ["@resvg/resvg-wasm@2.6.2", "ajv@8.20.0"],
      unparsed: ["../../node_modules/ajv/dist/ajv.js"],
    });
    // Names match literally: "fast.uri" must not match the "fast-uri" row.
    expect(unlisted(["fast.uri@3.1.9", "fast-uri@3.1.9"])).toEqual(["fast.uri@3.1.9"]);
  });

  it("names the shipped wasm and each shipped font, with its licence", () => {
    expect(notices).toContain("@resvg/resvg-wasm");
    expect(notices).toContain("MPL-2.0");
    const fonts = readdirSync(join(ROOT, "packages/raster/assets/fonts")).filter((f) =>
      f.endsWith(".ttf"),
    );
    expect(fonts.length).toBeGreaterThan(0);
    for (const f of fonts) expect(notices, f).toContain(`\`${f}\``);
    expect(notices).toContain("SIL Open Font License 1.1");
  });

  it("includes the ECharts NOTICE and the licence texts", () => {
    expect(notices).toContain("Apache ECharts\nCopyright 2017-2024 The Apache Software Foundation");
    expect(notices).toContain("Permission is hereby granted, free of charge");
    expect(notices).toContain("Redistribution and use in source and binary forms");
    expect(notices).toContain(
      "Permission to use, copy, modify, and/or distribute this software for any",
    );
  });
});
