import { describe, expect, it } from "vitest";
import {
  cutText,
  countFillNotice,
  heatmapColumnsNotice,
  escapeHtml,
  labelKey,
  niceCeil,
  normalizeLevel,
  nullProtoRecord,
  sanitizeText,
  seriesName,
  seriesNames,
  namingLabel,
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
  // §3.7 table, every raw value
  const TABLE: Record<string, string[]> = {
    trace: ["trace"],
    debug: ["debug", "dbug", "dbg"],
    info: ["info", "information", "informational", "notice"],
    warn: ["warn", "warning"],
    error: ["error", "err", "eror"],
    fatal: ["fatal", "crit", "critical", "panic", "alert", "emerg", "emergency"],
  };
  it.each(Object.entries(TABLE).flatMap(([lvl, raws]) => raws.map((r) => [r, lvl] as const)))(
    "table: %s -> %s (any case)",
    (raw, lvl) => {
      expect(normalizeLevel(raw)).toBe(lvl);
      expect(normalizeLevel(raw.toUpperCase())).toBe(lvl);
    },
  );
  it("trims surrounding whitespace", () => {
    expect(normalizeLevel(" INFO ")).toBe("info");
  });
  it.each(["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"])(
    "does not resolve the inherited property %s",
    (raw) => {
      expect(normalizeLevel(raw)).toBe("unknown");
    },
  );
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
  it("namingLabel: color, else the single differing label, else undefined", () => {
    expect(namingLabel([series({ job: "j", svc: "a" }), series({ job: "j", svc: "b" })])).toBe(
      "svc",
    );
    expect(namingLabel([series({ a: "1", b: "x" }), series({ a: "2", b: "y" })])).toBeUndefined();
    expect(namingLabel([series({ a: "1" }), series({ a: "1", b: "x" })])).toBe("b");
    expect(namingLabel([series({ a: "1" })])).toBeUndefined();
    expect(namingLabel([series({ a: "1" })], "pod")).toBe("pod");
  });
  it("D-17: a label absent on some series counts as a distinct value", () => {
    expect(seriesNames([series({ a: "1" }), series({ a: "1", b: "x" })])).toEqual([
      '{a="1"}',
      '{a="1",b="x"}',
    ]);
    expect(seriesNames([series({ b: "x" }), series({})])).toEqual(['{b="x"}', "{}"]);
    // the A5b collision case: env and job both differ
    const names = seriesNames([
      series({ job: "a" }),
      series({ job: "a", env: "p" }),
      series({ job: "b", env: "q" }),
    ]);
    expect(names).toEqual(['{job="a"}', '{env="p",job="a"}', '{env="q",job="b"}']);
    expect(new Set(names).size).toBe(3);
  });
  it("D-17: a color label absent on any series names every series by labelKey", () => {
    expect(seriesNames([series({ svc: "a", x: "1" }), series({ x: "2" })], "svc")).toEqual([
      '{svc="a",x="1"}',
      '{x="2"}',
    ]);
  });
  it("falls through when the color label is absent from the labels", () => {
    expect(seriesName({ svc: "a" }, { color: "zzz", varying: ["svc"] })).toBe("a");
  });
  it("returns an empty name when the single varying label is absent", () => {
    expect(seriesName({}, { varying: ["svc"] })).toBe("");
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
    [2.5, 2.5],
    [25, 25],
    [0.2, 0.2],
    [0.25, 0.25],
    [0.001, 0.001],
    [0.7, 1],
    [1e-7, 1e-7],
  ])("niceCeil(%s) = %s", (n, want) => {
    expect(niceCeil(n)).toBe(want);
  });
  it("maps non-finite input to 1 (the doc: any n <= 0 or non-finite -> 1)", () => {
    expect(niceCeil(Number.NaN)).toBe(1);
    expect(niceCeil(Infinity)).toBe(1);
    expect(niceCeil(-Infinity)).toBe(1);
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
  it("removes zero-width and directional marks and Unicode tag characters", () => {
    expect(sanitizeText("a\u200bb\u200fc\u2060d\u061ce\u200ef", 100)).toBe("abcdef");
    const tag = String.fromCodePoint(0xe0001, 0xe0041, 0xe007f);
    expect(sanitizeText(`x${tag}y`, 100)).toBe("xy");
    expect(sanitizeText("😀ok", 100)).toBe("😀ok");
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
  it("drops an unterminated OSC or CSI sequence to the end of the text", () => {
    expect(sanitizeText("a\x1b]0;titleb", 100)).toBe("a");
    expect(sanitizeText("a\x1b[31", 100)).toBe("a");
  });
  it("handles max 0, 1 and 2", () => {
    expect(sanitizeText("abc", 0)).toBe("");
    expect(sanitizeText("abc", 1)).toBe("…");
    expect(sanitizeText("😀😀", 2)).toBe("…");
    expect(sanitizeText("abc", 2)).toBe("a…");
    expect(sanitizeText("", 0)).toBe("");
  });
  it("removes every bidi control U+202A-U+202E and U+2066-U+2069", () => {
    const all = [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069];
    for (const cp of all) {
      expect(sanitizeText(`a${String.fromCodePoint(cp)}b`, 100), cp.toString(16)).toBe("ab");
    }
  });
  it("never ends in a lone high surrogate, whatever the cut position", () => {
    const text = "x😀y😀z😀";
    for (let max = 1; max <= text.length; max++) {
      const out = sanitizeText(text, max);
      expect(out.length, `max ${max}`).toBeLessThanOrEqual(max);
      const body = out.endsWith("…") ? out.slice(0, -1) : out;
      const last = body.charCodeAt(body.length - 1);
      expect(last >= 0xd800 && last <= 0xdbff, `max ${max}`).toBe(false);
    }
    // odd max: the unit before the ellipsis is a high surrogate, which is dropped
    expect(sanitizeText("a😀b", 3)).toBe("a…");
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

describe("cutText (D-188)", () => {
  it("leaves text that fits unchanged", () => {
    expect(cutText("a".repeat(500), 500)).toBe("a".repeat(500));
  });
  it("cuts to max units including the ellipsis", () => {
    const r = cutText("a".repeat(501), 500);
    expect(r).toBe(`${"a".repeat(499)}…`);
    expect(r.length).toBe(500);
  });
  it("removes a surrogate pair straddling the cut whole", () => {
    const r = cutText(`${"a".repeat(498)}😀zzz`, 500);
    expect(r).toBe(`${"a".repeat(498)}…`);
    expect(/[\ud800-\udfff]/.test(r)).toBe(false);
  });
  it("handles max 0 and 1", () => {
    expect(cutText("abc", 0)).toBe("");
    expect(cutText("abc", -3)).toBe("");
    expect(cutText("abc", 1)).toBe("…");
    expect(cutText("😀😀", 1)).toBe("…");
  });
});

describe("sanitizeText cut boundary (D-188)", () => {
  it("max-1, max, max+1", () => {
    expect(sanitizeText("abcd", 5)).toBe("abcd");
    expect(sanitizeText("abcde", 5)).toBe("abcde");
    expect(sanitizeText("abcdef", 5)).toBe("abcd…");
  });
  it("surrogate pair at the cut", () => {
    expect(sanitizeText("abc😀de", 5)).toBe("abc…");
    expect(sanitizeText("ab😀de", 5)).toBe("ab😀…");
  });
  it("max 0 and 1", () => {
    expect(sanitizeText("abc", 0)).toBe("");
    expect(sanitizeText("abc", 1)).toBe("…");
    expect(sanitizeText("", 0)).toBe("");
  });
});

describe("render-time notices (D-188)", () => {
  it("heatmapColumnsNotice", () => {
    expect(heatmapColumnsNotice(1200, 400, 3)).toBe(
      "1,200 timestamps averaged into 400 columns of up to 3",
    );
  });
  it("countFillNotice", () => {
    expect(countFillNotice("count_over_time")).toBe(
      "count_over_time: too many buckets to zero-fill; empty buckets are not shown as 0",
    );
    expect(countFillNotice("group_by_level")).toContain("group_by_level: ");
  });
});
