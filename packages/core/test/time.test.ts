import { describe, expect, it } from "vitest";
import {
  autoStep,
  escapeJsonForScript,
  fnv1a32,
  parseDuration,
  parseTimeExpr,
} from "../src/index.js";

describe("parseDuration", () => {
  it.each([
    ["1ms", 1],
    ["30s", 30_000],
    ["5m", 300_000],
    ["6h", 21_600_000],
    ["2d", 172_800_000],
    ["1w", 604_800_000],
    ["3650d", 3650 * 86_400_000],
  ])("%s", (d, ms) => expect(parseDuration(d)).toBe(ms));
  it("accepts exactly 3650 d in any unit and rejects one unit more", () => {
    expect(parseDuration("87600h")).toBe(3650 * 86_400_000);
    expect(() => parseDuration("87601h")).toThrowError(/duration/);
    expect(parseDuration("5256000m")).toBe(3650 * 86_400_000);
    expect(() => parseDuration("5256001m")).toThrowError(/duration/);
  });
  it.each([
    "",
    "0s",
    "01s",
    "1",
    "s",
    "1.5h",
    "1h30m",
    "-1h",
    "1y",
    "3651d",
    "522w",
    "1234567890s",
  ])("rejects %j", (d) => expect(() => parseDuration(d)).toThrowError(/duration/));
});

describe("parseTimeExpr", () => {
  const now = Date.UTC(2026, 11, 6, 12);
  it("resolves now and now-<Duration>", () => {
    expect(parseTimeExpr("now", now)).toBe(now);
    expect(parseTimeExpr("now-6h", now)).toBe(now - 6 * 3_600_000);
  });
  it("throws for relative expressions without a clock", () => {
    expect(() => parseTimeExpr("now", null)).toThrow();
    expect(() => parseTimeExpr("now-1h", null)).toThrow();
  });
  it("parses ISO times with zone, optional seconds and fractions", () => {
    expect(parseTimeExpr("2026-12-06T12:00Z", null)).toBe(now);
    expect(parseTimeExpr("2026-12-06T12:00:30.5Z", null)).toBe(now + 30_500);
    expect(parseTimeExpr("2026-12-06T12:00:00.123456789Z", null)).toBe(now + 123);
    expect(parseTimeExpr("2026-12-06T14:00:00+02:00", null)).toBe(now);
    expect(parseTimeExpr("2026-12-06T09:30:00-02:30", null)).toBe(now);
  });
  it.each([
    "2026-12-06T12:00",
    "2026-02-30T00:00Z",
    "2025-02-29T00:00Z",
    "2026-13-01T00:00Z",
    "2026-12-06T24:00Z",
    "2026-12-06T12:60Z",
    "2026-12-06T12:00:60Z",
    "2026-12-06T12:00+24:00",
    "yesterday",
    "now+1h",
    "now-0s",
    "1969-12-31T23:59:59Z",
    "2100-01-01T00:00:01Z",
  ])("rejects %j", (t) => expect(() => parseTimeExpr(t, now)).toThrow());
  it("accepts a leap day and the bounds", () => {
    expect(parseTimeExpr("2024-02-29T00:00Z", null)).toBe(Date.UTC(2024, 1, 29));
    expect(parseTimeExpr("1970-01-01T00:00Z", null)).toBe(0);
    expect(parseTimeExpr("2100-01-01T00:00Z", null)).toBe(4102444800000);
  });
  it("applies the 1970..2100 bounds to the instant, after the zone offset", () => {
    expect(() => parseTimeExpr("1970-01-01T00:00+01:00", null)).toThrow(/1970/);
    expect(parseTimeExpr("1970-01-01T01:00+01:00", null)).toBe(0);
    expect(parseTimeExpr("2100-01-01T00:00+00:00", null)).toBe(4102444800000);
    expect(parseTimeExpr("2100-01-01T01:00+01:00", null)).toBe(4102444800000);
    expect(() => parseTimeExpr("2099-12-31T23:59-01:00", null)).toThrow(/1970/);
    expect(parseTimeExpr("2099-12-31T23:59-00:01", null)).toBe(4102444800000);
  });
  it("rejects more than 9 fraction digits", () => {
    expect(parseTimeExpr("2026-12-06T12:00:00.123456789Z", null)).toBe(now + 123);
    expect(() => parseTimeExpr("2026-12-06T12:00:00.1234567890Z", null)).toThrow();
  });
  it("rejects a non-finite clock", () => {
    expect(() => parseTimeExpr("now", Number.NaN)).toThrow();
    expect(() => parseTimeExpr("now-1h", Number.NaN)).toThrow();
    expect(() => parseTimeExpr("now", Infinity)).toThrow();
  });
  it("bounds relative results", () => {
    expect(() => parseTimeExpr("now-3650d", Date.UTC(1975, 0, 1))).toThrow();
    expect(() => parseTimeExpr("now", 4102444800001)).toThrow();
  });
  it("throws E_TIME", () => {
    expect(() => parseTimeExpr("x", null)).toThrowError(
      expect.objectContaining({ diagnostics: [expect.objectContaining({ code: "E_TIME" })] }),
    );
  });
});

describe("autoStep", () => {
  it("rounds up to the nice list", () => {
    expect(autoStep(1000, 1000)).toBe(1000);
    expect(autoStep(1_500_000, 1000)).toBe(2000);
    expect(autoStep(6 * 3_600_000, 1000)).toBe(30_000);
    expect(autoStep(3_600_000, 100)).toBe(60_000);
    expect(autoStep(3_600_000, 1000)).toBe(5000);
    expect(autoStep(1, 1000)).toBe(1000);
  });
  it("caps at 7d", () => {
    expect(autoStep(3650 * 86_400_000, 1000)).toBe(604_800_000);
    expect(autoStep(1e15, 10)).toBe(604_800_000);
  });
});

describe("fnv1a32", () => {
  it("matches known vectors", () => {
    expect(fnv1a32("")).toBe(0x811c9dc5);
    expect(fnv1a32("a")).toBe(0xe40c292c);
    expect(fnv1a32("foobar")).toBe(0xbf9cf968);
  });
  it("hashes UTF-16 code units", () => {
    expect(fnv1a32("é")).not.toBe(fnv1a32("e"));
  });
  it("pins the exact hash of non-ASCII input (one code unit vs a surrogate pair)", () => {
    // "é" is the single unit 0xE9; "😀" is the pair 0xD83D 0xDE00 (hashed unit by unit, not as UTF-8)
    expect(fnv1a32("é")).toBe(0x6c0b6c44);
    expect(fnv1a32("😀")).toBe(0xcb31c4b8);
  });
});

describe("escapeJsonForScript", () => {
  it("escapes the five characters", () => {
    expect(escapeJsonForScript('{"a":"</script><!--&\u2028\u2029"}')).toBe(
      '{"a":"\\u003c/script\\u003e\\u003c!--\\u0026\\u2028\\u2029"}',
    );
    expect(escapeJsonForScript('{"a":1}')).toBe('{"a":1}');
  });
  it("replaces every occurrence, not just the first", () => {
    expect(escapeJsonForScript("<<>>&&\u2028\u2028\u2029\u2029")).toBe(
      "\\u003c\\u003c\\u003e\\u003e\\u0026\\u0026\\u2028\\u2028\\u2029\\u2029",
    );
  });
});
