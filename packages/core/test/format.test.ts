import { describe, expect, it } from "vitest";
import { canonicalJson, formatNumber, formatTime, formatValue } from "../src/index.js";

describe("formatNumber", () => {
  it.each([
    [1, "1"],
    [1.5, "1.5"],
    [1.005, "1.01"],
    [2.675, "2.68"],
    [-2.675, "-2.68"],
    [0.004, "0"],
    [-0.004, "0"],
    [-0, "0"],
    [10, "10"],
    [1234.5678, "1234.57"],
    [0.1 + 0.2, "0.3"],
    [1e-7, "0"],
    [123456789.125, "123456789.13"],
  ])("formatNumber(%s, 2) = %s", (n, want) => {
    expect(formatNumber(n, 2)).toBe(want);
  });
  it("supports other decimals and rejects non-finite input", () => {
    expect(formatNumber(1.23456, 3)).toBe("1.235");
    expect(formatNumber(5.5, 0)).toBe("6");
    expect(() => formatNumber(Number.NaN, 2)).toThrow(RangeError);
  });
});

describe("formatNumber rounding (§11: half away from zero, on the decimal value)", () => {
  it.each([
    [0.5, 0, "1"],
    [-0.5, 0, "-1"],
    [1.5, 0, "2"],
    [-1.5, 0, "-2"],
    [8.345, 2, "8.35"],
    [1.255, 2, "1.26"],
    [-1.255, 2, "-1.26"],
    [0.05, 1, "0.1"],
    [0.15, 1, "0.2"],
    [0.995, 2, "1"],
    [-0.005, 2, "-0.01"],
    [0.004, 2, "0"],
    [1e21, 2, "1000000000000000000000"],
    [123456789012345680000, 0, "123456789012345683968"], // the exact double, never exponent notation
  ])("formatNumber(%s, %s) = %s", (n, d, want) => {
    expect(formatNumber(n, d)).toBe(want);
  });
  it("never uses exponent notation and rejects Infinity", () => {
    expect(formatNumber(1e-10, 2)).toBe("0");
    expect(() => formatNumber(Infinity, 2)).toThrow(RangeError);
    expect(() => formatNumber(-Infinity, 2)).toThrow(RangeError);
  });
});

describe("canonicalJson", () => {
  it("sorts keys at every level and drops whitespace", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[3,{"y":2,"z":1}]},"b":1}',
    );
  });
  it("sorts by UTF-16 code units", () => {
    expect(canonicalJson({ b: 1, B: 2, é: 3, a: 4 })).toBe('{"B":2,"a":4,"b":1,"é":3}');
  });
  it("omits undefined members, nulls undefined array items, and turns -0 into 0", () => {
    expect(canonicalJson({ a: undefined, b: -0, c: [undefined, 1] })).toBe('{"b":0,"c":[null,1]}');
  });
  it("throws on NaN, Infinity and bigint", () => {
    expect(() => canonicalJson({ a: Number.NaN })).toThrow(TypeError);
    expect(() => canonicalJson([Infinity])).toThrow(TypeError);
    expect(() => canonicalJson({ a: 1n })).toThrow(TypeError);
  });
  it("orders keys by UTF-16 code unit, so a surrogate pair sorts before U+FFFF", () => {
    expect(canonicalJson({ "\uffff": 1, "😀": 2 })).toBe('{"😀":2,"\uffff":1}');
    expect(canonicalJson({ "😀": 1, "\ud7ff": 2 })).toBe('{"\ud7ff":2,"😀":1}');
  });
  it("serializes through toJSON, then canonicalizes the result", () => {
    expect(canonicalJson({ d: { toJSON: () => ({ b: 1, a: 2 }) } })).toBe('{"d":{"a":2,"b":1}}');
    expect(canonicalJson({ t: new Date(0) })).toBe('{"t":"1970-01-01T00:00:00.000Z"}');
    expect(canonicalJson({ u: { toJSON: () => undefined } })).toBe("{}");
  });
  it("turns functions and symbols into null in arrays and omits them in objects", () => {
    expect(canonicalJson([() => 1, Symbol("x"), undefined, 1])).toBe("[null,null,null,1]");
    expect(canonicalJson({ f: () => 1, s: Symbol("x"), a: 1 })).toBe('{"a":1}');
  });
  it("throws for a top-level value that has no JSON form", () => {
    expect(() => canonicalJson(undefined)).toThrow(TypeError);
    expect(() => canonicalJson(() => 1)).toThrow(TypeError);
  });
  it("handles null-prototype objects and strings that need escaping", () => {
    const o = Object.create(null) as Record<string, unknown>;
    o["__proto__"] = 'a"\n';
    expect(canonicalJson(o)).toBe('{"__proto__":"a\\"\\n"}');
  });
});

describe("formatValue", () => {
  it("prints null as an en dash", () => {
    expect(formatValue(null)).toBe("–");
  });
  it("prints NaN and the infinities as an en dash", () => {
    expect(formatValue(Number.NaN)).toBe("–");
    expect(formatValue(Infinity)).toBe("–");
    expect(formatValue(-Infinity)).toBe("–");
    expect(formatValue(Number.NaN, "bytes")).toBe("–");
    expect(formatValue(Infinity, "seconds")).toBe("–");
  });
  it("carries into the next unit when 3-digit rounding reaches the step ratio", () => {
    expect(formatValue(999.5, "milliseconds")).toBe("1 s");
    expect(formatValue(59.96, "seconds")).toBe("1 min");
    expect(formatValue(59.4, "seconds")).toBe("59.4 s");
    expect(formatValue(3599.9, "seconds")).toBe("1 h");
    expect(formatValue(1023.7 * 1024, "bytes")).toBe("1020 KiB");
    expect(formatValue(1048575, "bytes")).toBe("1020 KiB"); // 1023.999 KiB: 3 digits, still below 1024
    expect(formatValue(1048576, "bytes")).toBe("1 MiB");
    expect(formatValue(999999, "bits/s")).toBe("1 Mbit/s");
  });
  it("carries at the 3-digit rounding boundary (59.996 min, 999.5)", () => {
    expect(formatValue(59.996 * 60, "seconds")).toBe("1 h");
    expect(formatValue(999.5)).toBe("1k");
  });
  it("keeps a value below the step ratio in its unit when it rounds to 1020..1023 (3 digits)", () => {
    // §5.9 "3 significant digits": 1023.7 prints as 1020 B (not yet 1024), the next unit starts at 1024
    expect(formatValue(1023.7, "bytes")).toBe("1020 B");
    expect(formatValue(1024, "bytes")).toBe("1 KiB");
  });
  it("scales time units", () => {
    expect(formatValue(0.0123, "seconds")).toBe("12.3 ms");
    expect(formatValue(1.5, "seconds")).toBe("1.5 s");
    expect(formatValue(90, "seconds")).toBe("1.5 min");
    expect(formatValue(7200, "seconds")).toBe("2 h");
    expect(formatValue(1500, "milliseconds")).toBe("1.5 s");
    expect(formatValue(250, "microseconds")).toBe("250 µs");
    expect(formatValue(999.7, "nanoseconds")).toBe("1 µs");
    expect(formatValue(0, "milliseconds")).toBe("0 ms");
    expect(formatValue(-0.5, "seconds")).toBe("-500 ms");
  });
  it("uses IEC bytes and SI bits", () => {
    expect(formatValue(1536, "bytes")).toBe("1.5 KiB");
    expect(formatValue(5, "bytes")).toBe("5 B");
    expect(formatValue(1024 * 1024 * 3, "bytes")).toBe("3 MiB");
    expect(formatValue(2048, "bytes/s")).toBe("2 KiB/s");
    expect(formatValue(2500, "bits/s")).toBe("2.5 kbit/s");
  });
  it("formats percent and ratio", () => {
    expect(formatValue(12.345, "percent")).toBe("12.3%");
    expect(formatValue(0.4567, "ratio")).toBe("45.7%");
  });
  it("uses SI suffixes for counts, no unit and unknown units", () => {
    expect(formatValue(1234, "count")).toBe("1.23k");
    expect(formatValue(1234567)).toBe("1.23M");
    expect(formatValue(999999)).toBe("1M");
    expect(formatValue(42)).toBe("42");
    expect(formatValue(0.5)).toBe("0.5");
    expect(formatValue(1500, "req")).toBe("1.5k req");
    expect(formatValue(3, "req")).toBe("3 req");
  });
});

describe("formatTime", () => {
  const ts = Date.UTC(2026, 11, 6, 7, 8, 9, 45);
  it("formats UTC at each precision", () => {
    expect(formatTime(ts, "ms")).toBe("2026-12-06 07:08:09.045");
    expect(formatTime(ts, "s")).toBe("2026-12-06 07:08:09");
    expect(formatTime(ts, "min")).toBe("12-06 07:08");
    expect(formatTime(ts, "day")).toBe("2026-12-06");
    expect(formatTime(0, "s")).toBe("1970-01-01 00:00:00");
  });
});
