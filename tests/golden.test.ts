import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectGolden, isHostedCi } from "./support/golden.js";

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
    expectGolden("a.txt", "new", { dir, update: true, env: {} });
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("new");
    expectGolden("sub/dir/b.bin", new Uint8Array([1, 2, 3]), { dir, update: true, env: {} });
    expect([...readFileSync(join(dir, "sub/dir/b.bin"))]).toEqual([1, 2, 3]);
  });

  it("rejects names that escape the golden dir", () => {
    expect(() => expectGolden("../x", "x", { dir, update: true, env: {} })).toThrow(/escapes/);
    expect(() => expectGolden("a/../../x", "x", { dir, update: true, env: {} })).toThrow(/escapes/);
    expect(() => expectGolden(join(dir, "..", "x"), "x", { dir, update: true, env: {} })).toThrow(
      /escapes/,
    );
  });

  it("rejects a sibling directory that shares the golden dir's name as a prefix", () => {
    const evil = `${basename(dir)}-evil`;
    expect(() => expectGolden(`../${evil}/x`, "x", { dir, update: true, env: {} })).toThrow(
      /escapes/,
    );
    expect(existsSync(join(dir, "..", evil))).toBe(false);
  });

  it("reports a mismatch when the actual bytes are a strict prefix of the golden file, and vice versa", () => {
    writeFileSync(join(dir, "a.txt"), "hello world");
    expect(() => expectGolden("a.txt", "hello", { dir, update: false })).toThrow(
      /expected 11 bytes, got 5; first difference at byte 5/,
    );
    expect(() => expectGolden("a.txt", "hello world!", { dir, update: false })).toThrow(
      /expected 11 bytes, got 12; first difference at byte 11/,
    );
    expect(() => expectGolden("a.txt", "", { dir, update: false })).toThrow(/byte 0/);
  });

  it("compares binary bytes exactly", () => {
    writeFileSync(join(dir, "b.bin"), new Uint8Array([0, 255, 128]));
    expect(() =>
      expectGolden("b.bin", new Uint8Array([0, 255, 128]), { dir, update: false }),
    ).not.toThrow();
    expect(() =>
      expectGolden("b.bin", new Uint8Array([0, 255, 129]), { dir, update: false }),
    ).toThrow(/byte 2/);
  });

  describe("GOLDEN_UPDATE", () => {
    it("rewrites when GOLDEN_UPDATE=1 outside CI", () => {
      writeFileSync(join(dir, "a.txt"), "old");
      expectGolden("a.txt", "new", { dir, env: { GOLDEN_UPDATE: "1" } });
      expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("new");
    });
    it("does not rewrite without GOLDEN_UPDATE=1 (any other value)", () => {
      writeFileSync(join(dir, "a.txt"), "old");
      for (const v of [undefined, "", "0", "true"]) {
        expect(() => expectGolden("a.txt", "new", { dir, env: { GOLDEN_UPDATE: v } })).toThrow(
          /golden mismatch/,
        );
      }
      expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("old");
    });
    it.each([
      { GITHUB_ACTIONS: "true" },
      { GITLAB_CI: "true" },
      { BUILDKITE: "true" },
      { CIRCLECI: "true" },
      { JENKINS_URL: "http://j" },
    ])("refuses to rewrite on hosted CI %j, and leaves the file alone", (ci) => {
      writeFileSync(join(dir, "a.txt"), "old");
      expect(() =>
        expectGolden("a.txt", "new", { dir, env: { GOLDEN_UPDATE: "1", ...ci } }),
      ).toThrow(/refused on CI/);
      expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("old");
      expect(isHostedCi(ci)).toBe(true);
    });
    it("refuses an explicit update: true on hosted CI too", () => {
      writeFileSync(join(dir, "a.txt"), "old");
      expect(() =>
        expectGolden("a.txt", "new", { dir, update: true, env: { GITHUB_ACTIONS: "true" } }),
      ).toThrow(/refused on CI/);
      expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("old");
    });
    it("still compares on CI when GOLDEN_UPDATE is not set", () => {
      writeFileSync(join(dir, "a.txt"), "same");
      expect(() =>
        expectGolden("a.txt", "same", { dir, env: { GITHUB_ACTIONS: "true" } }),
      ).not.toThrow();
    });
    it("does not treat the local container's CI=true as hosted CI (scripts/dev.sh sets it)", () => {
      expect(isHostedCi({ CI: "true" })).toBe(false);
      expect(isHostedCi({})).toBe(false);
    });
  });
});
