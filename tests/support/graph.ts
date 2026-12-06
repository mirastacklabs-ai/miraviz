// contracts §1.2 import graph: the allowed edges, a source walker and the per-file violation check.
// Kept out of the test file so the tests can run the real functions against a temporary directory.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { scanImports } from "./imports.js";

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

export const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/** Every source file under `dir`, skipping node_modules and dist. */
export function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "node_modules" && e.name !== "dist") out.push(...walk(p));
    } else if (SOURCE.test(e.name)) out.push(p);
  }
  return out;
}

/** `@miraviz/*` names in a package.json (all dependency fields), sorted. */
export function pkgDeps(packagesDir: string, dir: string): string[] {
  const pkg = JSON.parse(readFileSync(join(packagesDir, dir, "package.json"), "utf8")) as Record<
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

/** Violations of the graph in one source file of package `dir` (under `root`/packages). Relative imports may
 *  not leave the package, except into `root`/tests/support (the shared test helpers). */
export function violations(root: string, dir: string, file: string, text: string): string[] {
  const out: string[] = [];
  const pkgDir = join(root, "packages", dir);
  const scan = scanImports(text);
  if (scan.dynamic > 0) out.push(`${file}: non-literal import()/require()`);
  for (const imp of scan.imports) {
    if (imp.spec.startsWith(".")) {
      const target = resolve(dirname(file), imp.spec);
      if (target.startsWith(join(root, "tests", "support") + sep)) continue;
      // core bundles the spec schema, the source of truth for spec v1 (A4)
      if (target === join(root, "schema", "v1.json")) continue;
      if (target === join(root, "schema", "sources-v1.json")) continue;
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

/** Violations in every source file of package `dir`, paths relative to `root`. */
export function packageViolations(root: string, dir: string): string[] {
  return walk(join(root, "packages", dir)).flatMap((file) =>
    violations(root, dir, file, readFileSync(file, "utf8")).map((v) =>
      v.replace(`${root}${sep}`, ""),
    ),
  );
}

/** The §1.2 allowed-graph block of docs/contracts.md as `{ package: [may import…] }`. `every package above`
 *  expands to all packages listed before it; `(none)` is empty; trailing `(…)` remarks are dropped. */
export function parseContractGraph(contracts: string): Record<string, string[]> {
  const start = contracts.indexOf("### 1.2 Allowed import graph");
  const end = contracts.indexOf("### 1.3", start);
  const section = contracts.slice(start, end);
  const out: Record<string, string[]> = {};
  const seen: string[] = [];
  for (const line of section.split("\n")) {
    const m = /^([a-z-]+)\s+→\s+(.*)$/.exec(line);
    if (!m) continue;
    const name = m[1] as string;
    const rhs = (m[2] as string).replace(/\([^)]*\)/g, "");
    if (/every package above/.test(rhs)) out[name] = [...seen];
    else
      out[name] = rhs
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== "");
    seen.push(name);
  }
  return out;
}
