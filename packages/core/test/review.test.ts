import { describe, expect, it } from "vitest";
import { themes } from "@miraviz/themes";
import * as core from "../src/index.js";
import {
  composeSvg,
  formatNumber,
  formatValue,
  hydrateOption,
  labelKey,
  nullProtoRecord,
  parseDuration,
  parseTimeExpr,
  protoReader,
  protoWrite,
  readJsonLines,
  roundSig,
  sanitizeText,
  seriesNames,
  serializeSvg,
  streamJsonArray,
  type MetricSeries,
  type SvgNode,
} from "../src/index.js";

const enc = new TextEncoder();
async function* chunks(parts: Uint8Array[]): AsyncIterable<Uint8Array> {
  for (const p of parts) yield p;
}
async function drain<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}
const err = async (p: Promise<unknown>): Promise<{ code?: string; message: string }> => {
  const e = (await p.catch((x: unknown) => x)) as {
    diagnostics?: Array<{ code: string }>;
    message: string;
  };
  return { code: e.diagnostics?.[0]?.code, message: e.message };
};

describe("Q01 §11 exports and roundSig", () => {
  it("exports every §11 helper", () => {
    for (const name of [
      "canonicalJson",
      "roundSig",
      "formatNumber",
      "escapeJsonForScript",
      "parseDuration",
      "parseTimeExpr",
      "autoStep",
      "hydrateOption",
      "fnv1a32",
    ]) {
      expect(typeof (core as Record<string, unknown>)[name], name).toBe("function");
    }
  });
  it("rounds to significant digits", () => {
    expect(roundSig(0.1 + 0.2, 12)).toBe(0.3);
    expect(roundSig(123456.789, 3)).toBe(123000);
    expect(roundSig(1 / 3, 12)).toBe(0.333333333333);
  });
  it("turns -0 into 0 and throws on non-finite input", () => {
    expect(Object.is(roundSig(-0, 12), 0)).toBe(true);
    expect(() => roundSig(Number.NaN, 12)).toThrow(RangeError);
    expect(() => roundSig(Infinity, 12)).toThrow(RangeError);
  });
});

describe("Q02 formatNumber with large values", () => {
  it.each([
    [1e15, "1000000000000000"],
    [1e20, "100000000000000000000"],
    [1e21, "1000000000000000000000"],
    [-1e21, "-1000000000000000000000"],
    [-1e20, "-100000000000000000000"],
    [123456789012345680000, "123456789012345683968"],
    [1e22, "10000000000000000000000"],
  ])("formatNumber(%s, 2) = %s", (n, want) => {
    expect(formatNumber(n, 2)).toBe(want);
  });
});

describe("Q15 formatValue never uses exponent notation", () => {
  it("prints tiny values in fixed point", () => {
    expect(formatValue(1e-7)).toBe("0.0000001");
    expect(formatValue(1.234e-9)).toBe("0.00000000123");
    expect(formatValue(-2.5e-8)).toBe("-0.000000025");
    expect(formatValue(0.00012)).toBe("0.00012");
    expect(formatValue(1e-7, "percent")).toBe("0.0000001%");
  });
});

describe("Q03 streaming one very large element", () => {
  it("handles a ~50 MB element in 64 KiB chunks in a few seconds", async () => {
    const piece = enc.encode("x".repeat(65536));
    async function* big(): AsyncIterable<Uint8Array> {
      yield enc.encode('{"a":[{"s":"');
      for (let i = 0; i < 800; i++) yield piece;
      yield enc.encode('"}]}');
    }
    const t0 = Date.now();
    const out = await drain(streamJsonArray(big(), [["a"]], { maxBytes: 1e9 }));
    const ms = Date.now() - t0;
    expect(out).toHaveLength(1);
    expect(((out[0]?.value as { s: string }).s as string).length).toBe(800 * 65536);
    expect(ms).toBeLessThan(5000);
  }, 20000);
});

describe("Q11 stream limits and cleanup", () => {
  it("counts the member limit in UTF-8 bytes", async () => {
    // 400k three-byte characters: 400k UTF-16 units but 1.2 MB
    const doc = enc.encode(JSON.stringify({ blob: "€".repeat(400_000), a: [1] }));
    const parts: Uint8Array[] = [];
    for (let i = 0; i < doc.length; i += 65536) parts.push(doc.subarray(i, i + 65536));
    const e = await err(drain(streamJsonArray(chunks(parts), [["a"]], { maxBytes: 1e8 })));
    expect(e.code).toBe("E_PARSE");
  });
  it("maps invalid UTF-8 to E_PARSE in both readers", async () => {
    const bad = new Uint8Array([0x5b, 0x22, 0xff, 0x22, 0x5d]);
    expect((await err(drain(streamJsonArray(chunks([bad]), [[]], { maxBytes: 99 })))).code).toBe(
      "E_PARSE",
    );
    const line = new Uint8Array([0x22, 0xff, 0x22, 0x0a]);
    expect(
      (await err(drain(readJsonLines(chunks([line]), { maxBytes: 99, maxLineBytes: 99 })))).code,
    ).toBe("E_PARSE");
  });
  it("closes the input iterator when parsing fails", async () => {
    let closed = false;
    async function* src(): AsyncIterable<Uint8Array> {
      try {
        yield enc.encode("[1,");
        yield enc.encode("}");
        yield enc.encode("never read");
      } finally {
        closed = true;
      }
    }
    const e = await err(drain(streamJsonArray(src(), [[]], { maxBytes: 99 })));
    expect(e.code).toBe("E_PARSE");
    expect(closed).toBe(true);
  });
  it("limits nesting depth to 512 in streamJsonArray and readJsonLines", async () => {
    const ok = `${"[".repeat(500)}${"]".repeat(500)}`;
    const deep = `${"[".repeat(600)}${"]".repeat(600)}`;
    expect(
      await drain(
        readJsonLines(chunks([enc.encode(`${ok}\n`)]), { maxBytes: 1e6, maxLineBytes: 1e6 }),
      ),
    ).toHaveLength(1);
    expect(
      (
        await err(
          drain(
            readJsonLines(chunks([enc.encode(`${deep}\n`)]), { maxBytes: 1e6, maxLineBytes: 1e6 }),
          ),
        )
      ).code,
    ).toBe("E_PARSE");
    expect(
      (
        await err(
          drain(streamJsonArray(chunks([enc.encode(`{"x":${deep}}`)]), [["a"]], { maxBytes: 1e6 })),
        )
      ).code,
    ).toBe("E_PARSE");
  });
  it("does not count brackets inside strings toward the depth", async () => {
    const line = JSON.stringify({ s: "[".repeat(2000) });
    expect(
      await drain(
        readJsonLines(chunks([enc.encode(`${line}\n`)]), { maxBytes: 1e6, maxLineBytes: 1e6 }),
      ),
    ).toHaveLength(1);
  });
});

describe("Q04 seriesName with __proto__ labels", () => {
  const mk = (x: string, p: string): MetricSeries => ({
    labels: nullProtoRecord([
      ["__proto__", p],
      ["x", x],
    ]),
    points: [],
  });
  it("keeps names distinct for series differing in a __proto__ label", () => {
    const names = seriesNames([mk("1", "a"), mk("1", "b"), mk("2", "a")]);
    expect(new Set(names).size).toBe(3);
    expect(names[0]).toBe('{__proto__="a",x="1"}');
    expect(labelKey(mk("1", "a").labels)).toBe('{__proto__="a",x="1"}');
  });
  it("uses the single varying __proto__ label as the name", () => {
    expect(seriesNames([mk("1", "a"), mk("1", "b")])).toEqual(["a", "b"]);
  });
});

describe("Q10 sanitizeText and surrogate pairs", () => {
  it("does not split a surrogate pair after ESC", () => {
    const smile = String.fromCharCode(0xd83d, 0xde00);
    expect(sanitizeText(`a\x1b${smile}b`, 99)).toBe("ab");
  });
});

describe("Q06 serializeSvg attribute rules", () => {
  const bad: SvgNode[] = [
    { tag: "rect", attrs: { style: "fill:red\\75rl(x)" } },
    { tag: "rect", attrs: { fill: "url(http://evil/x)" } },
    { tag: "rect", attrs: { style: "background:URL( data:x )" } },
    {
      tag: "g",
      children: [{ tag: "rect", attrs: { "xmlns:xlink": "http://www.w3.org/1999/xlink" } }],
    },
    { tag: "rect", attrs: { "foo:href": "#a" } },
    { tag: "rect", attrs: { "XLINK:HREF": "#a" } },
    { tag: "rect", attrs: { filter: "url(#ok) url(http://evil)" } },
  ];
  it.each(bad.map((n, i) => [i, n] as const))("rejects case %i", (_i, n) => {
    expect(() => serializeSvg(n)).toThrowError(/invalid SVG node/);
  });
  it("allows local url references, quoted or not, and xmlns:* on the root", () => {
    expect(serializeSvg({ tag: "rect", attrs: { fill: "url(#a)", stroke: "url( '#b' )" } })).toBe(
      '<rect fill="url(#a)" stroke="url( &#39;#b&#39; )"/>',
    );
    expect(
      serializeSvg({ tag: "svg", attrs: { "xmlns:xlink": "http://www.w3.org/1999/xlink" } }),
    ).toBe('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"/>');
  });
});

describe("Q07 / Q08 composeSvg", () => {
  const theme = themes.light;
  const body: SvgNode = {
    tag: "g",
    children: [
      { tag: "clipPath", attrs: { id: "c" } },
      { tag: "rect", attrs: { "clip-path": "url('#c')", mask: 'url("#c")', filter: "url( #c )" } },
    ],
  };
  it("rewrites quoted and unquoted url() references", () => {
    const svg = serializeSvg(
      composeSvg({
        width: 1200,
        columns: 1,
        theme,
        header: { title: "t", ask: "a", meta: "m" },
        panels: [{ title: "p", rationale: "r", body, height: 50 }],
      }),
    );
    expect(svg).toContain('clip-path="url(#p0-e0)"');
    expect(svg).toContain('mask="url(#p0-e0)"');
    expect(svg).toContain('filter="url(#p0-e0)"');
    expect(svg).not.toContain("url(#c)");
    expect(svg).not.toContain("#c'");
  });
  it("formats translate and viewBox numbers with formatNumber", () => {
    const svg = serializeSvg(
      composeSvg({
        width: 1000,
        columns: 3,
        theme,
        header: { title: "t", ask: "a", meta: "m" },
        panels: [
          { title: "a", rationale: "r", body: { tag: "g" }, height: 10 },
          { title: "b", rationale: "r", body: { tag: "g" }, height: 10 },
        ],
      }),
    );
    // cell width (1000 - 4*16)/3 = 312, x = 16 + 328 = 344; width 1000 prints without decimals
    expect(svg).toContain("translate(344,88)");
    const third = composeSvg({
      width: 1001,
      columns: 3,
      theme,
      header: { title: "t", ask: "a", meta: "m" },
      panels: [
        { title: "a", rationale: "r", body: { tag: "g" }, height: 10 },
        { title: "b", rationale: "r", body: { tag: "g" }, height: 10 },
      ],
    });
    expect(serializeSvg(third)).toMatch(/translate\(344\.33,88\)/);
  });
});

describe("Q09 hydrateOption skips data", () => {
  it("never turns series data, category data or names into functions", () => {
    const o = {
      xAxis: { data: ["$mv:time"], axisLabel: { formatter: "$mv:time" } },
      legend: { data: ["$mv:value"] },
      series: [
        { name: "$mv:value", data: [["$mv:time", "$mv:time"]], label: { formatter: "$mv:value" } },
      ],
    };
    const h = hydrateOption(o) as {
      xAxis: { data: unknown[]; axisLabel: { formatter: unknown } };
      legend: { data: unknown[] };
      series: Array<{ name: unknown; data: unknown; label: { formatter: unknown } }>;
    };
    expect(h.xAxis.data).toEqual(["$mv:time"]);
    expect(h.legend.data).toEqual(["$mv:value"]);
    expect(h.series[0]?.name).toBe("$mv:value");
    expect(h.series[0]?.data).toEqual([["$mv:time", "$mv:time"]]);
    expect(typeof h.xAxis.axisLabel.formatter).toBe("function");
    expect(typeof h.series[0]?.label.formatter).toBe("function");
  });
  it("keeps a __proto__ key as an own property", () => {
    const o = JSON.parse('{"__proto__":{"formatter":"$mv:time"},"a":1}') as Record<string, never>;
    const h = hydrateOption(o) as Record<string, unknown>;
    expect(Object.getPrototypeOf(h)).toBe(Object.prototype);
    expect(Object.keys(h)).toEqual(["__proto__", "a"]);
    expect(
      typeof (Object.getOwnPropertyDescriptor(h, "__proto__")?.value as { formatter: unknown })
        .formatter,
    ).toBe("function");
  });
});

describe("Q12 protobuf limits", () => {
  const read = (bytes: number[]): unknown => {
    const r = protoReader(Uint8Array.from(bytes));
    return r.next();
  };
  it("rejects a varint that does not fit in 64 bits", () => {
    const ok = [0x08, ...Array(9).fill(0xff), 0x01];
    expect((read(ok) as { value: bigint }).value).toBe((1n << 64n) - 1n);
    expect(() => read([0x08, ...Array(9).fill(0xff), 0x02])).toThrowError(/64 bits/);
    expect(() => read([0x08, ...Array(9).fill(0xff), 0x81, 0x00])).toThrowError(/invalid protobuf/);
  });
  it("rejects field numbers above 536870911", () => {
    const max = protoWrite([{ field: 536870911, value: 1n }]);
    expect(protoReader(max).next()?.field).toBe(536870911);
    // key = 536870912 << 3
    expect(() => read([0x80, 0x80, 0x80, 0x80, 0x10, 0x01])).toThrowError(/field number/);
  });
  it("lets callers set pos", () => {
    const buf = protoWrite([
      { field: 1, value: 5n },
      { field: 2, value: 6n },
    ]);
    const r = protoReader(buf);
    r.next();
    const mark = r.pos;
    expect(r.next()?.value).toBe(6n);
    r.pos = mark;
    expect(r.next()?.value).toBe(6n);
    r.pos = 0;
    expect(r.next()?.value).toBe(5n);
    expect(() => {
      r.pos = buf.length + 1;
    }).toThrow(RangeError);
  });
});

describe("Q13 time errors do not echo input", () => {
  it("keeps the raw input out of every message", () => {
    const secret = "SECRET-xyz";
    const cases: Array<() => unknown> = [
      () => parseDuration(secret),
      () => parseDuration("9999999d"),
      () => parseTimeExpr(secret, 0),
      () => parseTimeExpr("now-" + secret, 0),
      () => parseTimeExpr("2026-02-30T00:00Z", null),
      () => parseTimeExpr("2200-01-01T00:00Z", null),
      () => parseTimeExpr("now-1h", null),
      () => parseTimeExpr("2026-01-01T00:00+99:00", null),
    ];
    for (const c of cases) {
      let msg = "";
      try {
        c();
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg).not.toBe("");
      expect(msg).not.toContain(secret);
      expect(msg).not.toMatch(/2026|2200|9999999|now-1h/);
    }
  });
});

describe("Q14 themes are deeply frozen", () => {
  it("freezes nested objects and arrays", () => {
    const t = themes.light;
    expect(Object.isFrozen(t)).toBe(true);
    expect(Object.isFrozen(t.color)).toBe(true);
    expect(Object.isFrozen(t.palette)).toBe(true);
    expect(Object.isFrozen(themes.dark.levels)).toBe(true);
    expect(() => {
      (t.palette as string[])[0] = "#000000";
    }).toThrow(TypeError);
  });
});
