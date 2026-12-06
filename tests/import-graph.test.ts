// contracts §1.2: the allowed import graph, checked against packages/*/package.json and the sources' imports.
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ALLOWED,
  SOURCE,
  packageViolations,
  parseContractGraph,
  pkgDeps,
  violations,
  walk,
} from "./support/graph.js";
import { scanImports } from "./support/imports.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES = join(ROOT, "packages");
const dirs = readdirSync(PACKAGES).filter((d) => statSync(join(PACKAGES, d)).isDirectory());

describe("import graph (§1.2)", () => {
  it("covers every package directory, and only those", () => {
    expect([...dirs].sort()).toEqual(Object.keys(ALLOWED).sort());
  });

  it("ALLOWED equals the table in docs/contracts.md §1.2", () => {
    const contracts = readFileSync(join(ROOT, "docs", "contracts.md"), "utf8");
    const table = parseContractGraph(contracts);
    expect(Object.keys(table).sort()).toEqual(Object.keys(ALLOWED).sort());
    for (const [pkg, deps] of Object.entries(table)) {
      expect([...(ALLOWED[pkg] ?? [])].sort(), pkg).toEqual([...deps].sort());
    }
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
    const extra = pkgDeps(PACKAGES, dir).filter((d) => !(ALLOWED[dir] ?? []).includes(d));
    expect(extra, `@miraviz/${dir} may not depend on ${extra.join(", ")}`).toEqual([]);
  });

  it.each(dirs)(
    "%s: source files import only allowed packages and stay inside the package",
    (dir) => {
      expect(packageViolations(ROOT, dir)).toEqual([]);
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
});

describe("walk and packageViolations on a temporary tree", () => {
  let root: string;
  const put = (rel: string, text: string): void => {
    const f = join(root, rel);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, text);
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "miraviz-graph-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("finds a violating .mts file, and ignores node_modules, dist and non-source files", () => {
    put(
      "packages/core/src/ok.ts",
      'import { a } from "@miraviz/themes";\nimport { b } from "./b.js";\n',
    );
    put("packages/core/src/bad.mts", '/* c */ import x from "@miraviz/adapters";\n');
    put("packages/core/src/bad2.cts", 'const y = require("@miraviz/snapshot");\n');
    put("packages/core/node_modules/dep/x.ts", 'import "@miraviz/adapters";\n');
    put("packages/core/dist/x.js", 'import "@miraviz/adapters";\n');
    put("packages/core/README.md", 'import "@miraviz/adapters";\n');
    put("packages/core/test/t.mjs", 'export * from "../../adapters/src/x.js";\n');
    const files = walk(join(root, "packages", "core")).map((f) => f.slice(root.length + 1));
    expect(files.sort()).toEqual([
      "packages/core/src/bad.mts",
      "packages/core/src/bad2.cts",
      "packages/core/src/ok.ts",
      "packages/core/test/t.mjs",
    ]);
    const bad = packageViolations(root, "core");
    expect(bad).toHaveLength(3);
    expect(bad.join("\n")).toMatch(/bad\.mts: imports @miraviz\/adapters/);
    expect(bad.join("\n")).toMatch(/bad2\.cts: imports @miraviz\/snapshot/);
    expect(bad.join("\n")).toMatch(/t\.mjs: relative import/);
  });

  it("passes a clean tree", () => {
    put(
      "packages/core/src/a.ts",
      'import { t } from "@miraviz/themes";\nexport * from "./b.js";\n',
    );
    put("packages/cli/src/a.ts", 'import { c } from "@miraviz/core";\nimport "@miraviz/server";\n');
    expect(packageViolations(root, "core")).toEqual([]);
    expect(packageViolations(root, "cli")).toEqual([]);
  });

  it("allows the shared test helpers and nothing else outside the package", () => {
    put("packages/core/test/a.ts", 'import { g } from "../../../tests/support/golden.js";\n');
    put("packages/core/test/b.ts", 'import { g } from "../../../tests/other.js";\n');
    const bad = packageViolations(root, "core");
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatch(/b\.ts: relative import/);
  });

  it("SOURCE matches the module extensions", () => {
    for (const f of ["a.ts", "a.tsx", "a.mts", "a.cts", "a.js", "a.jsx", "a.mjs", "a.cjs"]) {
      expect(SOURCE.test(f), f).toBe(true);
    }
    for (const f of ["a.json", "a.md", "a.d.ts.map", "a.css", "ats"]) {
      expect(SOURCE.test(f), f).toBe(false);
    }
  });
});

describe("import scanner and violation rules", () => {
  const v = (dir: string, text: string): string[] =>
    violations(ROOT, dir, join(PACKAGES, dir, "src", "x.ts"), text);

  it("flags forbidden package imports in every syntax", () => {
    const forbidden = [
      'import { a } from "@miraviz/adapters";',
      'import type { a } from "@miraviz/adapters";',
      'export * from "@miraviz/adapters/src/x";',
      'export { a } from "@miraviz/adapters";',
      'export type { a } from "@miraviz/adapters";',
      'export * as ns from "@miraviz/adapters";',
      'import "@miraviz/adapters";',
      'import a, { b } from "@miraviz/adapters";',
      'import * as a from "@miraviz/adapters";',
      'const a = await import("@miraviz/adapters");',
      'const a = require("@miraviz/adapters");',
      'import {\n  a,\n  b,\n} from "@miraviz/adapters";',
      'import a = require("@miraviz/adapters");',
      "import x from '@miraviz/adapters';",
      "const a = await import(`@miraviz/adapters`);",
    ];
    for (const text of forbidden) expect(v("core", text), text).toHaveLength(1);
    expect(v("core", 'import { a } from "@miraviz/themes";')).toEqual([]);
  });

  it("sees imports that a line-start regex would miss", () => {
    const hidden = [
      '/* c */ import x from "@miraviz/adapters";',
      '/* a */ /* b */ export { x } from "@miraviz/adapters";',
      'if (a) import("@miraviz/adapters");',
      'if (a) await import("@miraviz/adapters").then(f);',
      'import { "a-b" as c } from "@miraviz/adapters";',
      'import { a as "x" , "y-z" as w } from "@miraviz/adapters";',
      'import type { "a-b" as c } from "@miraviz/adapters";',
      'const x = 1; import("@miraviz/adapters");',
      'foo(() => import("@miraviz/adapters"));',
      'const s = `${await import("@miraviz/adapters")}`;',
      'a\n/* c */\nimport\n  x\nfrom\n"@miraviz/adapters"\n',
    ];
    for (const text of hidden) expect(v("core", text), text).toHaveLength(1);
  });

  it("is not fooled by import-like text in comments, strings, regexes and member calls", () => {
    const harmless = [
      '// import x from "@miraviz/adapters";',
      '/* import x from "@miraviz/adapters"; */',
      "const s = 'import x from \"@miraviz/adapters\"';",
      'const s = `import("@miraviz/adapters")`;',
      'const r = /import\\s+"@miraviz\\/adapters"/;',
      'const r = /["\']/g; const t = "x";',
      'obj.import("@miraviz/adapters");',
      'obj.require("@miraviz/adapters");',
      "const m = import.meta.url;",
      'const importance = 1; const requirement = "@miraviz/adapters";',
    ];
    for (const text of harmless) expect(v("core", text), text).toEqual([]);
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
    expect(v("core", 'const a = await import("./" + name);')).toHaveLength(1);
    expect(v("core", 'const a = await import("./x.js");')).toEqual([]);
  });

  it("tells type-only imports from runtime imports", () => {
    const kinds = (text: string): boolean[] => scanImports(text).imports.map((i) => i.typeOnly);
    expect(kinds('import type { A } from "x";')).toEqual([true]);
    expect(kinds('import type A from "x";')).toEqual([true]);
    expect(kinds('import type * as A from "x";')).toEqual([true]);
    expect(kinds('export type { A } from "x";')).toEqual([true]);
    expect(kinds('import { A } from "x";')).toEqual([false]);
    expect(kinds('import type from "x";')).toEqual([false]); // a default import named "type"
    expect(kinds('import "x";')).toEqual([false]);
    expect(kinds('export { A } from "x";')).toEqual([false]);
    expect(kinds('import("x");')).toEqual([false]);
  });
});
