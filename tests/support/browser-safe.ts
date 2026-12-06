// contracts §1.2 "Browser-safe modules": core/format, hydrate, payload and escape must not use Node APIs, because
// `html` bundles them into the page. The check works on tokens (comments and strings cannot hide or fake a use)
// and follows the local import graph transitively.
import { dirname, join, relative, resolve } from "node:path";
import { scanImports, tokenize, type ImportRef } from "./imports.js";

/** Local modules a browser-safe module may import (relative to the package's src dir). `contracts/` holds types. */
export const BROWSER_SAFE_MODULES = ["escape.ts", "format.ts", "hydrate.ts", "payload.ts"];
const CONTRACTS_PREFIX = "contracts/";
/** Non-relative specifiers a browser-safe module may import, type-only. */
export const BROWSER_SAFE_TYPE_PACKAGES = ["@miraviz/themes"];

/** Identifiers that mean "Node" wherever they appear (also as `globalThis.process`, `globalThis["process"]`). */
const FORBIDDEN_IDS = new Set([
  "process",
  "Buffer",
  "require",
  "createRequire",
  "__dirname",
  "__filename",
]);

/** Token-level findings in one file, without looking at what it imports. */
export function forbiddenUses(text: string): string[] {
  const out: string[] = [];
  const toks = tokenize(text);
  toks.forEach((t, i) => {
    if (t.kind === "id" && FORBIDDEN_IDS.has(t.value)) out.push(`uses ${t.value}`);
    // globalThis["process"], globalThis['Buffer']
    if (t.kind === "str" && FORBIDDEN_IDS.has(t.value) && toks[i - 1]?.value === "[") {
      out.push(`indexes ${t.value}`);
    }
    // import.meta
    if (t.kind === "id" && t.value === "import" && toks[i + 1]?.value === ".") {
      out.push("uses import.meta");
    }
  });
  return out;
}

/** The module specifier problems of one file: a spec must be a type-only allowed package, or a relative path
 *  that resolves (after `.js` → `.ts`) to an allowed local module. Returns the local files to check next. */
function specProblems(
  file: string,
  srcDir: string,
  imports: ImportRef[],
  problems: string[],
): string[] {
  const next: string[] = [];
  for (const imp of imports) {
    if (imp.spec.startsWith(".")) {
      const target = resolve(dirname(file), imp.spec).replace(/\.js$/, ".ts");
      const rel = relative(srcDir, target);
      const ok =
        !rel.startsWith("..") &&
        (BROWSER_SAFE_MODULES.includes(rel) || rel.startsWith(CONTRACTS_PREFIX));
      if (ok) next.push(target);
      else
        problems.push(
          `${relative(srcDir, file)} imports "${imp.spec}" (not a browser-safe module)`,
        );
    } else if (!(BROWSER_SAFE_TYPE_PACKAGES.includes(imp.spec) && imp.typeOnly)) {
      problems.push(`${relative(srcDir, file)} imports "${imp.spec}"`);
    }
  }
  return next;
}

/** Everything wrong with `entry` and, transitively, the local modules it imports. `read` returns the text of a
 *  file (absolute path), or undefined when it does not exist. */
export function browserSafeProblems(
  entry: string,
  srcDir: string,
  read: (absPath: string) => string | undefined,
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const queue = [join(srcDir, entry)];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = read(file);
    if (text === undefined) {
      problems.push(`${relative(srcDir, file)} does not exist`);
      continue;
    }
    for (const f of forbiddenUses(text)) problems.push(`${relative(srcDir, file)} ${f}`);
    const scan = scanImports(text);
    if (scan.dynamic > 0)
      problems.push(`${relative(srcDir, file)} has a non-literal import()/require()`);
    queue.push(...specProblems(file, srcDir, scan.imports, problems));
  }
  return problems;
}
