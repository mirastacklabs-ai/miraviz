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
