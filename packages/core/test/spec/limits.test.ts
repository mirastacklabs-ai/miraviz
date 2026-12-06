import { describe, expect, it } from "vitest";
import { parseSpec } from "../../src/spec/index.js";
import { mutated, validSpec } from "./helpers.js";

describe("parseSpec: size cap", () => {
  it("rejects a document over 256 KiB with E_FILE_TOO_LARGE and does not parse it", () => {
    const text = JSON.stringify({ ...validSpec(), pad: "x".repeat(262144) });
    const r = parseSpec(text, "big.json");
    expect(r.spec).toBeUndefined();
    expect(r.diagnostics).toHaveLength(1);
    expect(r.diagnostics[0]).toMatchObject({
      code: "E_FILE_TOO_LARGE",
      severity: "error",
      pointer: "",
      file: "big.json",
      suggestion: "export a shorter range or aggregate before exporting",
    });
    expect(r.diagnostics[0]!.message).toMatch(/^"big\.json" is 256\.\d KiB; the limit is 256 KiB$/);
  });

  it("counts UTF-8 bytes, not UTF-16 units", () => {
    // 90000 x 3-byte characters = 270000 bytes but only 90000 UTF-16 units
    const text = JSON.stringify({ ...validSpec(), pad: "€".repeat(90000) });
    expect(parseSpec(text, "s.json").diagnostics[0]?.code).toBe("E_FILE_TOO_LARGE");
  });

  it("accepts a document of exactly 256 KiB", () => {
    const base = JSON.stringify({ ...validSpec(), pad: "" });
    const text = JSON.stringify({ ...validSpec(), pad: "x".repeat(262144 - base.length) });
    expect(new TextEncoder().encode(text).length).toBe(262144);
    expect(parseSpec(text, "s.json").diagnostics.map((d) => d.code)).toEqual(["E_UNKNOWN_FIELD"]);
  });
});

describe("parseSpec: filter regex checks", () => {
  const filter = (operator: string, value: string) =>
    mutated(
      (s) =>
        (s.panels[0].transform = [{ op: "rate" }, { op: "filter", label: "a", operator, value }]),
    );

  it.each([
    "a.*",
    "(ab)+",
    "(a|b)*c",
    "foo|bar",
    "\\.",
    "[a-z]+\\d{2,3}",
    "(?:ab)+",
    "(?<n>a)+",
    "[(+*]+",
    "a{,3}",
  ])("accepts %j", (value) => {
    expect(filter("=~", value)).toEqual([]);
    expect(filter("!~", value)).toEqual([]);
  });

  it.each([
    ["does not compile", "(", "must be a valid regular expression"],
    ["does not compile (class)", "[a", "must be a valid regular expression"],
    ["numbered backreference", "(a)\\1", "must not use backreferences"],
    ["named backreference", "(?<x>a)\\k<x>", "must not use backreferences"],
    ["positive lookahead", "a(?=b)", "must not use lookahead or lookbehind"],
    ["negative lookahead", "a(?!b)", "must not use lookahead or lookbehind"],
    ["positive lookbehind", "(?<=a)b", "must not use lookahead or lookbehind"],
    ["negative lookbehind", "(?<!a)b", "must not use lookahead or lookbehind"],
    ["nested plus", "(a+)+", "must not use nested quantifiers such as (a+)+"],
    ["nested star", "(a*)*b", "must not use nested quantifiers such as (a+)+"],
    ["nested in alternation", "(x|a+){2}", "must not use nested quantifiers such as (a+)+"],
    ["nested deeper", "((a+)b)+", "must not use nested quantifiers such as (a+)+"],
  ])("%s", (_name, value, detail) => {
    for (const operator of ["=~", "!~"]) {
      const d = filter(operator, value);
      expect(d).toHaveLength(1);
      expect(d[0]).toMatchObject({ code: "E_SCHEMA", pointer: "/panels/0/transform/1/value" });
      expect(d[0]!.message).toBe(`/panels/0/transform/1/value: ${detail}`);
    }
  });

  it("does not check plain = and != values", () => {
    expect(filter("=", "(a+)+")).toEqual([]);
    expect(filter("!=", "(")).toEqual([]);
  });

  it("is reported next to other schema errors", () => {
    const d = mutated((s) => {
      s.title = "";
      s.panels[0].transform = [{ op: "filter", label: "a", operator: "=~", value: "(a+)+" }];
    });
    expect(d.map((x) => x.pointer)).toEqual(["/panels/0/transform/0/value", "/title"]);
  });
});
