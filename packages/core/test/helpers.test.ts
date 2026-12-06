import { describe, expect, it } from "vitest";
import {
  escapeHtml,
  labelKey,
  niceCeil,
  normalizeLevel,
  nullProtoRecord,
  sanitizeText,
  seriesName,
  seriesNames,
  type MetricSeries,
} from "../src/index.js";

const series = (labels: Record<string, string>): MetricSeries => ({ labels, points: [] });

describe("normalizeLevel", () => {
  it.each([
    ["trace", "trace"],
    ["DBG", "debug"],
    ["dbug", "debug"],
    ["Information", "info"],
    ["notice", "info"],
    ["WARNING", "warn"],
    ["err", "error"],
    ["eror", "error"],
    ["CRIT", "fatal"],
    ["panic", "fatal"],
    ["emergency", "fatal"],
    ["verbose", "unknown"],
    ["", "unknown"],
  ])("%s -> %s", (raw, want) => {
    expect(normalizeLevel(raw)).toBe(want);
  });
  it("treats absent as unknown", () => {
    expect(normalizeLevel(undefined)).toBe("unknown");
  });
});

describe("labelKey", () => {
  it("sorts keys and JSON-escapes values", () => {
    expect(labelKey({ b: "2", a: 'x"y\\z\n' })).toBe('{a="x\\"y\\\\z\\n",b="2"}');
  });
  it("renders an empty label set as {}", () => {
    expect(labelKey({})).toBe("{}");
  });
  it("sorts by UTF-16 code units, not locale", () => {
    expect(labelKey({ a: "1", B: "2" })).toBe('{B="2",a="1"}');
  });
});

describe("seriesName (§3.6)", () => {
  it("uses the color label's value", () => {
    expect(seriesName({ svc: "api", pod: "p1" }, { color: "svc", varying: ["svc", "pod"] })).toBe(
      "api",
    );
  });
  it("uses the single varying label's value", () => {
    expect(seriesName({ svc: "api", job: "j" }, { varying: ["svc"] })).toBe("api");
  });
  it("falls back to labelKey without __name__", () => {
    expect(seriesName({ __name__: "m", a: "1", b: "2" }, { varying: ["a", "b"] })).toBe(
      '{a="1",b="2"}',
    );
  });
  it("falls back to the metric name when no labels remain", () => {
    expect(seriesName({ __name__: "up" }, { varying: [], metricName: "up" })).toBe("up");
    expect(seriesName({ __name__: "up" }, { varying: [] })).toBe("up");
  });
  it("seriesNames derives the varying labels from the set", () => {
    expect(seriesNames([series({ job: "j", svc: "a" }), series({ job: "j", svc: "b" })])).toEqual([
      "a",
      "b",
    ]);
    expect(seriesNames([series({ a: "1", b: "x" }), series({ a: "2", b: "y" })])).toEqual([
      '{a="1",b="x"}',
      '{a="2",b="y"}',
    ]);
    expect(seriesNames([series({ svc: "a", pod: "p" })], "pod")).toEqual(["p"]);
    expect(seriesNames([series({ __name__: "up" })])).toEqual(["up"]);
  });
});

describe("niceCeil", () => {
  it("maps 0 and non-positive input to 1", () => {
    expect(niceCeil(0)).toBe(1);
    expect(niceCeil(-5)).toBe(1);
  });
  it.each([
    [1, 1],
    [1.1, 2],
    [2, 2],
    [2.1, 2.5],
    [2.6, 5],
    [5, 5],
    [5.1, 10],
    [73, 100],
    [0.3, 0.5],
    [0.011, 0.02],
    [1000, 1000],
    [1001, 2000],
    [99999, 100000],
  ])("niceCeil(%s) = %s", (n, want) => {
    expect(niceCeil(n)).toBe(want);
  });
});

describe("sanitizeText (§11)", () => {
  it("strips CSI and OSC escape sequences and other ESC pairs", () => {
    expect(sanitizeText("a\x1b[31mred\x1b[0m b", 100)).toBe("ared b");
    expect(sanitizeText("x\x1b]0;title\x07y", 100)).toBe("xy");
    expect(sanitizeText("x\x1b]8;;http://e\x1b\\link", 100)).toBe("xlink");
    expect(sanitizeText("p\x1bcq", 100)).toBe("pq");
  });
  it("removes C0 (except tab/newline), DEL and C1 controls", () => {
    expect(sanitizeText("a\x00b\x07c\x7fd\x85e\x9bf", 100)).toBe("abcdef");
  });
  it("removes bidi overrides and isolates", () => {
    expect(sanitizeText("a‮b‪c⁦d⁩e", 100)).toBe("abcde");
  });
  it("collapses whitespace runs and trims", () => {
    expect(sanitizeText("  a \t\n b\r\n\n c  ", 100)).toBe("a b c");
  });
  it("cuts to max UTF-16 units with an ellipsis", () => {
    const out = sanitizeText("abcdefghij", 5);
    expect(out).toBe("abcd…");
    expect(out.length).toBe(5);
    expect(sanitizeText("abc", 5)).toBe("abc");
  });
  it("does not leave half a surrogate pair", () => {
    const out = sanitizeText("ab😀cd", 4);
    expect(out).toBe("ab…");
  });
});

describe("escapeHtml", () => {
  it("escapes & < > \" '", () => {
    expect(escapeHtml(`<img src="x" onerror='a&b'>`)).toBe(
      "&lt;img src=&quot;x&quot; onerror=&#39;a&amp;b&#39;&gt;",
    );
  });
  it("escapes ampersands first (no double escaping of its own output)", () => {
    expect(escapeHtml("&amp;")).toBe("&amp;amp;");
  });
});

describe("nullProtoRecord", () => {
  it("has a null prototype and sorted keys", () => {
    const r = nullProtoRecord([
      ["b", 2],
      ["a", 1],
    ]);
    expect(Object.getPrototypeOf(r)).toBeNull();
    expect(Object.keys(r)).toEqual(["a", "b"]);
  });
  it("stores a __proto__ key as plain data", () => {
    const r = nullProtoRecord<string>([
      ["__proto__", "evil"],
      ["x", "y"],
    ]);
    expect(Object.keys(r)).toEqual(["__proto__", "x"]);
    expect(Object.getPrototypeOf(r)).toBeNull();
    expect(r["__proto__"]).toBe("evil");
    expect(({} as Record<string, unknown>)["evil"]).toBeUndefined();
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  });
});
