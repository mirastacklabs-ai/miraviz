// C5 (D-161): every third-party package inlined into the CLI bundle is listed, with its version, in THIRD_PARTY_NOTICES.md.
// The set comes from the bundle itself: esbuild marks each inlined module with a `// ...node_modules/.pnpm/<id>/node_modules/<pkg>/` comment.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE = join(ROOT, "plugin/bin/miraviz.mjs");
const notices = readFileSync(join(ROOT, "THIRD_PARTY_NOTICES.md"), "utf8");

/** `name@version` of every package whose modules are inlined in the bundle. */
export function bundledPackages(bundleText: string): string[] {
  const found = new Set<string>();
  const re =
    /^\/\/ [^\n]*node_modules\/\.pnpm\/([^/\n]+)\/node_modules\/((?:@[^/\n]+\/)?[^/\n]+)\//gm;
  for (const m of bundleText.matchAll(re)) {
    const dirName = m[1] as string;
    const name = m[2] as string;
    // pnpm dir names are `<name with / as +>@<version>[_peer...]`.
    const version = dirName.slice(name.replace("/", "+").length + 1).split("_")[0];
    found.add(`${name}@${version}`);
  }
  return [...found].sort();
}

describe("THIRD_PARTY_NOTICES.md", () => {
  it("lists every package inlined in the bundle, with its version", () => {
    expect(existsSync(BUNDLE), "build first: scripts/dev.sh build").toBe(true);
    const pkgs = bundledPackages(readFileSync(BUNDLE, "utf8"));
    // The extraction really sees the dependency graph (guards against a silent regex miss).
    for (const must of ["echarts", "zrender", "ajv", "tslib", "fast-uri"]) {
      expect(
        pkgs.some((p) => p.startsWith(`${must}@`)),
        must,
      ).toBe(true);
    }
    const missing = pkgs.filter((p) => {
      const at = p.lastIndexOf("@");
      const name = p.slice(0, at);
      const version = p.slice(at + 1);
      return !new RegExp(
        `\\|\\s*${name.replace(/[/-]/g, "\\$&")}\\s*\\|\\s*${version.replace(/\./g, "\\.")}\\s*\\|`,
      ).test(notices);
    });
    expect(missing).toEqual([]);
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
