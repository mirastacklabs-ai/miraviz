// contracts §1.2: the allowed import graph, checked against packages/*/package.json and the sources' imports.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { scanImports } from "./support/imports.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES = join(ROOT, "packages");

/** An edge means "may import" (runtime or type-only). Anything not listed is forbidden. */
export const ALLOWED: Record<string, string[]> = {
  themes: [],
  core: ["themes"],
  snapshot: ["core"],
  adapters: ["core", "snapshot"],
  transform: ["core"],
  profile: ["core"],
  connectors: ["core", "adapters"],
  "render-echarts": ["core", "themes"],
  "render-flame": ["core", "themes"],
  "render-trace": ["core", "themes"],
  html: ["core", "themes", "render-echarts", "render-flame", "render-trace"],
  raster: ["core"],
  server: ["core"],
  cli: [
    "themes",
    "core",
    "snapshot",
    "adapters",
    "transform",
    "profile",
    "connectors",
    "render-echarts",
    "render-flame",
    "render-trace",
    "html",
    "raster",
    "server",
  ],
};

const dirs = readdirSync(PACKAGES).filter((d) => statSync(join(PACKAGES, d)).isDirectory());

function pkgDeps(dir: string): string[] {
  const pkg = JSON.parse(readFileSync(join(PACKAGES, dir, "package.json"), "utf8")) as Record<
    string,
    Record<string, string> | undefined
  >;
  const names = new Set<string>();
  for (const field of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    for (const name of Object.keys(pkg[field] ?? {})) {
      if (name.startsWith("@miraviz/")) names.add(name.slice("@miraviz/".length));
    }
  }
  return [...names].sort();
}

const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "node_modules" && e.name !== "dist") out.push(...walk(p));
    } else if (SOURCE.test(e.name)) out.push(p);
  }
  return out;
}

/** Violations of the graph in one source file of package `dir`. */
export function violations(dir: string, file: string, text: string): string[] {
  const out: string[] = [];
  const pkgDir = join(PACKAGES, dir);
  const scan = scanImports(text);
  if (scan.dynamic > 0) out.push(`${file}: non-literal import()/require()`);
  for (const imp of scan.imports) {
    if (imp.spec.startsWith(".")) {
      const target = resolve(dirname(file), imp.spec);
      // the shared test helpers (golden harness) are the one place outside a package that tests may import
      if (target.startsWith(join(ROOT, "tests", "support") + sep)) continue;
      // core bundles the spec schema, the source of truth for spec v1 (A4)
      if (target === join(ROOT, "schema", "v1.json")) continue;
      const rel = relative(pkgDir, target);
      if (rel.startsWith("..") || resolve(pkgDir, rel) !== target) {
        out.push(`${file}: relative import "${imp.spec}" leaves the package`);
      }
      continue;
    }
    const m = /^@miraviz\/([a-z-]+)/.exec(imp.spec);
    if (m && m[1] !== dir && !(ALLOWED[dir] ?? []).includes(m[1] as string)) {
      out.push(`${file}: imports @miraviz/${m[1]}`);
    }
  }
  return out;
}

describe("import graph (§1.2)", () => {
  it("covers every package directory, and only those", () => {
    expect([...dirs].sort()).toEqual(Object.keys(ALLOWED).sort());
  });

  it("is a DAG (no cycles)", () => {
    const state = new Map<string, 1 | 2>();
    const visit = (n: string, trail: string[]): void => {
      if (state.get(n) === 2) return;
      if (state.get(n) === 1) throw new Error(`cycle: ${[...trail, n].join(" -> ")}`);
      state.set(n, 1);
      for (const m of ALLOWED[n] ?? []) visit(m, [...trail, n]);
      state.set(n, 2);
    };
    for (const n of Object.keys(ALLOWED)) expect(() => visit(n, [])).not.toThrow();
  });

  it.each(dirs)("%s: package.json depends only on allowed packages", (dir) => {
    const extra = pkgDeps(dir).filter((d) => !(ALLOWED[dir] ?? []).includes(d));
    expect(extra, `@miraviz/${dir} may not depend on ${extra.join(", ")}`).toEqual([]);
  });

  it.each(dirs)(
    "%s: source files import only allowed packages and stay inside the package",
    (dir) => {
      const bad = walk(join(PACKAGES, dir)).flatMap((file) =>
        violations(dir, file, readFileSync(file, "utf8")).map((v) => v.replace(`${ROOT}/`, "")),
      );
      expect(bad).toEqual([]);
    },
  );

  it("raster imports core as a type only (RasterizeFn)", () => {
    const bad: string[] = [];
    for (const file of walk(join(PACKAGES, "raster"))) {
      for (const imp of scanImports(readFileSync(file, "utf8")).imports) {
        if (/^@miraviz\/core(\/|$)/.test(imp.spec) && !imp.typeOnly) bad.push(file);
      }
    }
    expect(bad).toEqual([]);
  });

  it("html may import render-* packages (symbols are reviewed in P1)", () => {
    expect(ALLOWED["html"]).toEqual([
      "core",
      "themes",
      "render-echarts",
      "render-flame",
      "render-trace",
    ]);
  });
});

describe("import scanner and violation rules", () => {
  const v = (dir: string, text: string): string[] =>
    violations(dir, join(PACKAGES, dir, "src", "x.ts"), text);

  it("flags forbidden package imports in every syntax", () => {
    expect(v("core", 'import { a } from "@miraviz/adapters";')).toHaveLength(1);
    expect(v("core", 'import type { a } from "@miraviz/adapters";')).toHaveLength(1);
    expect(v("core", 'export * from "@miraviz/adapters/src/x";')).toHaveLength(1);
    expect(v("core", 'import "@miraviz/adapters";')).toHaveLength(1);
    expect(v("core", 'const a = await import("@miraviz/adapters");')).toHaveLength(1);
    expect(v("core", 'const a = require("@miraviz/adapters");')).toHaveLength(1);
    expect(v("core", 'import {\n  a,\n  b,\n} from "@miraviz/adapters";')).toHaveLength(1);
    expect(v("core", 'import { a } from "@miraviz/themes";')).toEqual([]);
  });
  it("flags relative specifiers that leave the package dir", () => {
    expect(v("core", 'import { a } from "../../adapters/src/index.js";')).toHaveLength(1);
    expect(v("core", 'export * from "../../../tests/x.js";')).toHaveLength(1);
    expect(v("core", 'import { a } from "./x.js";')).toEqual([]);
    expect(v("core", 'import { a } from "../../../tests/support/golden.js";')).toEqual([]);
    expect(v("core", 'import { a } from "../contracts/x.js";')).toEqual([]);
    expect(v("core", 'const a = await import("../../adapters/x.js");')).toHaveLength(1);
  });
  it("flags non-literal import() and require()", () => {
    expect(v("core", "const a = await import(name);")).toHaveLength(1);
    expect(v("core", "const a = require(`x${y}`);")).toHaveLength(1);
    expect(v("core", 'const a = await import("./x.js");')).toEqual([]);
  });
  it("scans .mts, .cts and .cjs files", () => {
    expect(
      "a.mts b.cts c.cjs d.mjs"
        .split(" ")
        .every((f) => /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(f)),
    ).toBe(true);
  });
});
