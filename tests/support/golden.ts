// Golden-test harness: compares bytes with tests/golden/<name>; rewrites them only when GOLDEN_UPDATE=1
// (root script `pnpm golden:update`).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const GOLDEN_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "golden");

export interface GoldenOptions {
  /** Directory holding the golden files. Default: tests/golden. */
  dir?: string;
  /** Rewrite instead of compare. Default: process.env.GOLDEN_UPDATE === "1". */
  update?: boolean;
}

function toBuffer(actual: string | Uint8Array): Buffer {
  return typeof actual === "string" ? Buffer.from(actual, "utf8") : Buffer.from(actual);
}

function firstDiff(a: Buffer, b: Buffer): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return n;
}

/** Throws if `actual` differs byte for byte from the golden file `name` (a relative path under the golden dir). */
export function expectGolden(
  name: string,
  actual: string | Uint8Array,
  opts: GoldenOptions = {},
): void {
  const dir = resolve(opts.dir ?? GOLDEN_DIR);
  const file = resolve(dir, name);
  if (!file.startsWith(dir + sep)) throw new Error(`golden name escapes the golden dir: ${name}`);
  const update = opts.update ?? process.env["GOLDEN_UPDATE"] === "1";
  const bytes = toBuffer(actual);

  if (update) {
    if (!existsSync(file) || !readFileSync(file).equals(bytes)) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, bytes);
    }
    return;
  }
  if (!existsSync(file)) {
    throw new Error(
      `golden file missing: tests/golden/${name}. Run "pnpm golden:update" to create it.`,
    );
  }
  const expected = readFileSync(file);
  if (!expected.equals(bytes)) {
    const at = firstDiff(expected, bytes);
    throw new Error(
      `golden mismatch for ${name}: expected ${expected.length} bytes, got ${bytes.length}; ` +
        `first difference at byte ${at}. If the change is intended, run "pnpm golden:update".`,
    );
  }
}
