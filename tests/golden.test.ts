import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectGolden } from "./support/golden.js";

describe("golden harness", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "miraviz-golden-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("passes on identical bytes", () => {
    writeFileSync(join(dir, "a.txt"), "hello");
    expect(() => expectGolden("a.txt", "hello", { dir, update: false })).not.toThrow();
    expect(() =>
      expectGolden("a.txt", new TextEncoder().encode("hello"), { dir, update: false }),
    ).not.toThrow();
  });

  it("fails on a mismatch and does not rewrite the file", () => {
    writeFileSync(join(dir, "a.txt"), "hello");
    expect(() => expectGolden("a.txt", "hellO", { dir, update: false })).toThrow(
      /first difference at byte 4/,
    );
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("hello");
  });

  it("fails on a missing golden file unless updating", () => {
    expect(() => expectGolden("missing.txt", "x", { dir, update: false })).toThrow(
      /pnpm golden:update/,
    );
  });

  it("rewrites (and creates, including subdirectories) only in update mode", () => {
    writeFileSync(join(dir, "a.txt"), "old");
    expectGolden("a.txt", "new", { dir, update: true });
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("new");
    expectGolden("sub/dir/b.bin", new Uint8Array([1, 2, 3]), { dir, update: true });
    expect([...readFileSync(join(dir, "sub/dir/b.bin"))]).toEqual([1, 2, 3]);
  });

  it("rejects names that escape the golden dir", () => {
    expect(() => expectGolden("../x", "x", { dir, update: true })).toThrow(/escapes/);
  });
});
