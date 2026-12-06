import { describe, expect, it } from "vitest";
import { compileFilterRegex, filterRegexProblem } from "../../src/spec/filter-regex.js";

const HOSTILE = "a".repeat(1023) + "!";

describe("compileFilterRegex (D-18: V8 linear engine)", () => {
  it("compiles with the l flag", () => {
    expect(compileFilterRegex("a+").flags).toContain("l");
  });

  it.each(["(a|a)+", "(a|aa)*", "(\\w|\\d)+x"])("is linear on hostile input for %s", (p) => {
    const re = compileFilterRegex(p);
    const t0 = performance.now();
    expect(re.test(HOSTILE)).toBe(false);
    expect(re.test("a".repeat(1023))).toBe(p === "(\\w|\\d)+x" ? false : true);
    expect(performance.now() - t0).toBeLessThan(50);
  });
});

describe("filterRegexProblem scanner", () => {
  it.each(["(\\w+)+", "(.+)+", "([a-z]+)*", "(a+){2}", "(a+?)+", "((a)+)+", "(?<n>a+)+"])(
    "rejects nested quantifier %s",
    (p) => {
      expect(filterRegexProblem(p)).toMatch(/nested quantifiers/);
    },
  );
  it("accepts benign patterns", () => {
    for (const p of ["a+", "(ab)+", "(?<n>ab)+", "[a-z]+x", "\\w+", "(?:a|b)c"]) {
      expect(filterRegexProblem(p)).toBeUndefined();
    }
  });
  it("length 256 ok, 257 rejected", () => {
    expect(filterRegexProblem("a".repeat(256))).toBeUndefined();
    expect(filterRegexProblem("a".repeat(257))).toMatch(/256/);
  });
  it("rejects backreferences and lookarounds", () => {
    expect(filterRegexProblem("(a)\\1")).toMatch(/backreferences/);
    expect(filterRegexProblem("(?<n>a)\\k<n>")).toMatch(/backreferences/);
    expect(filterRegexProblem("a(?=b)")).toMatch(/lookahead/);
  });
  it("refuses patterns the linear engine cannot compile", () => {
    expect(filterRegexProblem("(")).toBeDefined();
  });
});

describe("class and escape edge cases", () => {
  it("treats \\1 inside a class as a literal octal escape, not a backreference", () => {
    // contracts §3.7 rejects backreferences (\1...); a class is not one. The scanner skips classes; the linear
    // engine decides whether it compiles.
    expect(filterRegexProblem("[\\1]")).toBeUndefined();
  });
  it("rejects an invalid pattern", () => {
    expect(filterRegexProblem("a(")).toMatch(/valid regular expression/);
  });
});
