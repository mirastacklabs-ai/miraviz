// contracts §1.2: the allowed import graph, checked against packages/*/package.json and the sources' imports.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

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

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "node_modules" && e.name !== "dist") out.push(...walk(p));
    } else if (/\.(ts|tsx|js|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

interface Import {
  pkg: string;
  typeOnly: boolean;
}
function imports(file: string): Import[] {
  const text = readFileSync(file, "utf8");
  const out: Import[] = [];
  const re =
    /(?:^|\n)\s*(import|export)\s+(type\s+)?([^;'"]*?)\s*from\s*["']@miraviz\/([a-z-]+)(?:\/[^"']*)?["']/g;
  for (const m of text.matchAll(re))
    out.push({ pkg: m[4] as string, typeOnly: m[2] !== undefined });
  for (const m of text.matchAll(/(?:import|require)\s*\(\s*["']@miraviz\/([a-z-]+)/g)) {
    out.push({ pkg: m[1] as string, typeOnly: false });
  }
  for (const m of text.matchAll(/(?:^|\n)\s*import\s*["']@miraviz\/([a-z-]+)/g)) {
    out.push({ pkg: m[1] as string, typeOnly: false });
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

  it.each(dirs)("%s: source files import only allowed packages", (dir) => {
    const bad: string[] = [];
    for (const file of walk(join(PACKAGES, dir))) {
      for (const imp of imports(file)) {
        if (imp.pkg === dir) continue;
        if (!(ALLOWED[dir] ?? []).includes(imp.pkg))
          bad.push(`${file.slice(ROOT.length + 1)} imports @miraviz/${imp.pkg}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("raster imports core as a type only (RasterizeFn)", () => {
    const bad: string[] = [];
    for (const file of walk(join(PACKAGES, "raster"))) {
      for (const imp of imports(file)) {
        if (imp.pkg === "core" && !imp.typeOnly) bad.push(file.slice(ROOT.length + 1));
      }
    }
    expect(bad).toEqual([]);
  });

  it("html imports render-* packages for scripts only (documented, not machine-checkable here)", () => {
    // §1.2 restricts html's use of render-echarts/render-flame/render-trace to ECHARTS_BUNDLE_JS and the
    // widget scripts; this guards the edge list, while the symbols are reviewed in P1.
    expect(ALLOWED["html"]).toEqual([
      "core",
      "themes",
      "render-echarts",
      "render-flame",
      "render-trace",
    ]);
  });
});
