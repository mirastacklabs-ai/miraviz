// C3b review Q03: readSnapshot reads at most MAX_FILE_BYTES + 1 bytes from the descriptor, even when the file grows after
// its fstat (simulated: fstat reports a small size). MAX_FILE_BYTES is lowered so the test stays small.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isMiravizError } from "@miraviz/core";

const MAX = 1000;
let bytesRead = 0;

vi.mock("@miraviz/core", async (orig) => ({
  ...(await orig<typeof import("@miraviz/core")>()),
  MAX_FILE_BYTES: 1000,
}));
vi.mock("node:fs/promises", async (orig) => {
  const fsp = await orig<typeof import("node:fs/promises")>();
  return {
    ...fsp,
    open: async (...args: Parameters<typeof fsp.open>) => {
      const fh = await fsp.open(...args);
      const stat = fh.stat.bind(fh);
      const read = fh.read.bind(fh) as (...a: unknown[]) => Promise<{ bytesRead: number }>;
      const readFile = fh.readFile.bind(fh) as () => Promise<Buffer>;
      Object.assign(fh, {
        // The file "grew" after this fstat.
        stat: async () => Object.assign(await stat(), { size: 10 }),
        read: async (...a: unknown[]) => {
          const r = await read(...a);
          bytesRead += r.bytesRead;
          return r;
        },
        readFile: async () => {
          const b = await readFile();
          bytesRead += b.byteLength;
          return b;
        },
      });
      return fh;
    },
  };
});
const { readSnapshot } = await import("../src/io.js");

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("C3b review Q03: readSnapshot is bounded by the descriptor read", () => {
  it(`refuses a file that grew past the limit after fstat, reading at most ${MAX} + 1 bytes`, async () => {
    const cwd = mkdtempSync(join(tmpdir(), "miraviz-c3b-snap-"));
    dirs.push(cwd);
    mkdirSync(join(cwd, ".miraviz"));
    writeFileSync(join(cwd, ".miraviz", "s.json"), " ".repeat(50 * MAX));
    bytesRead = 0;
    let err: unknown;
    try {
      await readSnapshot(".miraviz/s.json", cwd);
    } catch (e) {
      err = e;
    }
    expect(isMiravizError(err) && err.diagnostics[0]?.code).toBe("E_FILE_TOO_LARGE");
    expect(bytesRead).toBeLessThanOrEqual(MAX + 1);
  });
});
