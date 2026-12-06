import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

describe("FetchError construction", () => {
  it("only errors.ts calls `new FetchError(`; everything else uses fetchError()/backendError()", () => {
    const offenders = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts") && f !== "errors.ts")
      .filter((f) => /new\s+FetchError\s*\(/.test(readFileSync(join(src, f), "utf8")));
    expect(offenders).toEqual([]);
  });
});
