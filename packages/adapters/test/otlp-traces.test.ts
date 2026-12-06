import { describe, expect, it } from "vitest";
import { canonicalJson, FILE_LIMITS } from "@miraviz/core";
import { otlpTraces } from "../src/formats/otlp-traces.js";
import { chunked, fixture, head, opts, traces, view } from "./trace-util.js";

const parse = async (data: Uint8Array | string, o = opts()) => otlpTraces.parse(chunked(data), o);

describe("otlp-traces detect", () => {
  it("matches resourceSpans and batches, nothing else", () => {
    expect(otlpTraces.detect({ head: head(fixture("otlp-traces.json")) })).toBe(true);
    expect(otlpTraces.detect({ head: head(fixture("tempo-batches.json")) })).toBe(true);
    expect(otlpTraces.detect({ head: head('{"resourceLogs":[]}') })).toBe(false);
    expect(otlpTraces.detect({ head: head('{"a":{"resourceSpans":[]}}') })).toBe(false);
    expect(otlpTraces.detect({ head: head("[1]") })).toBe(false);
    expect(otlpTraces.detect({ head: head("") })).toBe(false);
  });
  it("tolerates a truncated head", () => {
    const text = fixture("otlp-traces.json").toString("utf8");
    expect(otlpTraces.detect({ head: head(text.slice(0, 40)) })).toBe(true);
    expect(
      otlpTraces.detect({ head: head('{"other": [1,2,{"x":"y"}], "resourceSpans": [{"re') }),
    ).toBe(true);
  });
});

describe("otlp-traces parse", () => {
  it("maps hex ids, service, status, times and parents", async () => {
    const r = await parse(fixture("otlp-traces.json"));
    expect(r.format).toBe("otlp-traces");
    const d = traces(r);
    expect(d.kind).toBe("trace");
    expect(d.truncation).toEqual({ truncated: false, hits: [] });
    expect(d.spans.map(view)).toEqual([
      {
        t: "5b8efff798038103d269b633813fc60c",
        s: "eee19b7ec3c1b174",
        p: undefined,
        n: "GET /cart",
        svc: "checkout",
        a: 1700000000000000000n,
        b: 1700000000050000000n,
        st: "error",
      },
      {
        t: "5b8efff798038103d269b633813fc60c",
        s: "eee19b7ec3c1b175",
        p: "eee19b7ec3c1b174",
        n: "db",
        svc: "checkout",
        a: 1700000000010000000n,
        b: 1700000000020000000n,
        st: "ok",
      },
      {
        t: "5b8efff798038103d269b633813fc60c",
        s: "eee19b7ec3c1b176",
        p: undefined,
        n: "unset",
        svc: "checkout",
        a: 1700000000030000000n,
        b: 1700000000040000000n,
        st: "error",
      },
      {
        t: "00000000000000000000000000000002",
        s: "0000000000000002",
        p: undefined,
        n: "orphan",
        svc: "",
        a: 1700000001000000000n,
        b: 1700000001000000000n,
        st: "unset",
      },
    ]);
  });
  it("flattens every AnyValue type into sorted, null-prototype attrs", async () => {
    const d = traces(await parse(fixture("otlp-traces.json")));
    const a = (d.spans[0] as { attrs: Record<string, unknown> }).attrs;
    expect(Object.getPrototypeOf(a)).toBeNull();
    expect(Object.keys(a)).toEqual([...Object.keys(a)].sort());
    expect(a["http.method"]).toBe("GET");
    expect(a["http.status_code"]).toBe(500);
    expect(a["big"]).toBe("9223372036854775807"); // not exactly representable: kept as digits
    expect(a["ratio"]).toBe(0.5);
    expect(a["cached"]).toBe(true);
    expect(a["raw"]).toBe("AQID");
    expect(a["tags"]).toBe('["a",2]');
    expect(a["meta"]).toBe('{"a":"x","z":false}');
    expect("empty" in a).toBe(false);
    expect(a["constructor"]).toBe("c");
  });
  it("keeps __proto__ attribute keys as plain data without polluting", async () => {
    const d = traces(await parse(fixture("otlp-traces.json")));
    const a = (d.spans[0] as { attrs: Record<string, unknown> }).attrs;
    expect(Object.keys(a)).toContain("__proto__");
    expect(a["__proto__"]).toBe("polluted");
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    expect(Object.getPrototypeOf(a)).toBeNull();
  });
  it("base64-decodes Tempo ids in the batches form", async () => {
    const d = traces(await parse(fixture("tempo-batches.json")));
    expect(d.spans.map(view)).toEqual([
      {
        t: "5b8efff798038103d269b633813fc60c",
        s: "eee19b7ec3c1b174",
        p: undefined,
        n: "root",
        svc: "gateway",
        a: 1700000000000000000n,
        b: 1700000000100000000n,
        st: "unset",
      },
      {
        t: "5b8efff798038103d269b633813fc60c",
        s: "eee19b7ec3c1b173",
        p: "eee19b7ec3c1b174",
        n: "child",
        svc: "gateway",
        a: 1700000000010000000n,
        b: 1700000000020000000n,
        st: "ok",
      },
    ]);
  });
  it("accepts URL-safe base64 and unpadded ids", async () => {
    const doc = JSON.stringify({
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: "W47_95gDgQPSabYzgT_GDA",
                  spanId: "7uGbfsPBsXQ",
                  name: "n",
                  startTimeUnixNano: "1",
                },
              ],
            },
          ],
        },
      ],
    });
    const s = traces(await parse(doc)).spans[0];
    expect([s?.traceId, s?.spanId]).toEqual([
      "5b8efff798038103d269b633813fc60c",
      "eee19b7ec3c1b174",
    ]);
  });
  it("is deterministic: same input, same bytes, whatever the chunking", async () => {
    const buf = fixture("otlp-traces.json");
    const ser = (r: Awaited<ReturnType<typeof parse>>): string =>
      canonicalJson(
        JSON.parse(
          JSON.stringify(r.dataset, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v)),
        ),
      );
    const a = ser(await otlpTraces.parse(chunked(buf, 3), opts()));
    const b = ser(await otlpTraces.parse(chunked(buf, 1000), opts()));
    expect(a).toBe(b);
  });
  it("parses an empty export", async () => {
    expect(traces(await parse('{"resourceSpans":[]}')).spans).toEqual([]);
  });
});

describe("otlp-traces limits", () => {
  const span = (t: number, s: number): unknown => ({
    traceId: t.toString(16).padStart(32, "0"),
    spanId: s.toString(16).padStart(16, "0"),
    name: `s${s}`,
    startTimeUnixNano: "5",
  });
  const doc = (spans: unknown[]): string =>
    JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] });

  it("keeps the first N spans of each trace and records maxSpansPerTrace", async () => {
    const spans = [span(1, 1), span(1, 2), span(2, 3), span(1, 4), span(2, 5), span(2, 6)];
    const d = traces(
      await parse(doc(spans), opts({ limits: { ...FILE_LIMITS, maxSpansPerTrace: 2 } })),
    );
    expect(d.spans.map((s) => s.name)).toEqual(["s1", "s2", "s3", "s5"]);
    expect(d.truncation).toEqual({
      truncated: true,
      hits: [{ limit: "maxSpansPerTrace", max: 2 }],
    });
  });
  it("keeps the first N traces in input order and records maxTracesPerSearch", async () => {
    const spans = [span(3, 1), span(1, 2), span(3, 3), span(2, 4), span(1, 5)];
    const d = traces(
      await parse(doc(spans), opts({ limits: { ...FILE_LIMITS, maxTracesPerSearch: 2 } })),
    );
    expect(d.spans.map((s) => s.name)).toEqual(["s1", "s2", "s3", "s5"]);
    expect(d.truncation).toEqual({
      truncated: true,
      hits: [{ limit: "maxTracesPerSearch", max: 2 }],
    });
  });
  it("lists both hits sorted by limit name", async () => {
    const spans = [span(1, 1), span(1, 2), span(2, 3)];
    const lim = { ...FILE_LIMITS, maxSpansPerTrace: 1, maxTracesPerSearch: 1 };
    const d = traces(await parse(doc(spans), opts({ limits: lim })));
    expect(d.truncation.hits).toEqual([
      { limit: "maxSpansPerTrace", max: 1 },
      { limit: "maxTracesPerSearch", max: 1 },
    ]);
  });
  it("streams: consumes a large input chunk by chunk", async () => {
    const parts: string[] = ['{"resourceSpans":['];
    for (let i = 0; i < 3000; i++) {
      parts.push(`${i ? "," : ""}{"scopeSpans":[{"spans":[${JSON.stringify(span(1, i + 1))}]}]}`);
    }
    parts.push("]}");
    let pulled = 0;
    async function* src(): AsyncIterable<Uint8Array> {
      for (const p of parts) {
        pulled++;
        yield new TextEncoder().encode(p);
      }
    }
    const d = traces(
      await otlpTraces.parse(src(), opts({ limits: { ...FILE_LIMITS, maxSpansPerTrace: 5 } })),
    );
    expect(pulled).toBe(parts.length);
    expect(d.spans).toHaveLength(5);
    expect(d.truncation.hits).toEqual([{ limit: "maxSpansPerTrace", max: 5 }]);
  });
});

describe("otlp-traces errors", () => {
  const bad = (detail: string, data: string, o = opts()) =>
    expect(parse(data, o)).rejects.toMatchObject({
      diagnostics: [{ code: "E_PARSE", message: expect.stringContaining(detail) }],
    });
  const one = (s: Record<string, unknown>): string =>
    JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [s] }] }] });
  const ok = {
    traceId: "5b8efff798038103d269b633813fc60c",
    spanId: "eee19b7ec3c1b174",
    name: "x",
    startTimeUnixNano: "1",
  };

  it("E_PARSE on malformed JSON", () => bad("", '{"resourceSpans": [{'));
  it("E_PARSE when the top level is not an object", () => bad("top level", "[1,2]"));
  it("E_PARSE when a resourceSpans entry is not an object", () =>
    bad("not an object", '{"resourceSpans":[1]}'));
  it("E_PARSE when scopeSpans or spans are not arrays", async () => {
    await bad("scopeSpans", '{"resourceSpans":[{"scopeSpans":{}}]}');
    await bad("spans is not", '{"resourceSpans":[{"scopeSpans":[{"spans":{}}]}]}');
  });
  it("E_PARSE for ids that are neither hex nor base64", async () => {
    await bad("traceId", one({ ...ok, traceId: "not an id!" }));
    await bad("spanId", one({ ...ok, spanId: "zz" }));
    await bad("traceId", one({ ...ok, traceId: "abcd" })); // hex but wrong length, base64 of 3 bytes
    await bad("parentSpanId", one({ ...ok, parentSpanId: "1234567890123456789" }));
  });
  it("E_PARSE for a missing id or time", async () => {
    await bad("traceId", one({ ...ok, traceId: undefined }));
    await bad("startTimeUnixNano", one({ ...ok, startTimeUnixNano: undefined }));
    await bad("endTimeUnixNano", one({ ...ok, endTimeUnixNano: "-1" }));
  });
  it("E_FILE_TOO_LARGE once cumulative bytes exceed maxBytes", async () => {
    await expect(parse(fixture("otlp-traces.json"), opts({ maxBytes: 100 }))).rejects.toMatchObject(
      {
        diagnostics: [{ code: "E_FILE_TOO_LARGE" }],
      },
    );
  });
});

describe("otlp-traces numeric timestamps", () => {
  it("E_PARSE for a JSON number that cannot hold nanoseconds exactly", async () => {
    const doc =
      '{"resourceSpans":[{"scopeSpans":[{"spans":[{"traceId":"5b8efff798038103d269b633813fc60c","spanId":"eee19b7ec3c1b174","startTimeUnixNano":1700000001000000000}]}]}]}';
    await expect(parse(doc)).rejects.toMatchObject({ diagnostics: [{ code: "E_PARSE" }] });
  });
});

const otlpSpan = {
  traceId: "5b8efff798038103d269b633813fc60c",
  spanId: "eee19b7ec3c1b174",
  name: "x",
  startTimeUnixNano: "1000",
};
const wrap = (spans: unknown[]): unknown => ({ scopeSpans: [{ spans }] });
const spanName = (r: Awaited<ReturnType<typeof parse>>): string[] =>
  traces(r).spans.map((s) => s.name);

describe("otlp-traces D-21 wrappers", () => {
  const block = wrap([otlpSpan]);
  it("detects result and trace wrappers, not other nesting", () => {
    const d = (t: string): boolean => otlpTraces.detect({ head: head(t) });
    expect(d(JSON.stringify({ result: { resourceSpans: [block] } }))).toBe(true);
    expect(d(JSON.stringify({ trace: { resourceSpans: [block] } }))).toBe(true);
    expect(d(JSON.stringify({ trace: { batches: [block] } }))).toBe(true);
    expect(d(JSON.stringify({ result: { batches: [] } }))).toBe(true);
    expect(d('{"result":{"resourceSpans":[{"scop')).toBe(true);
    expect(d('{"result":{"x":1}}')).toBe(false);
    expect(d('{"result":[1]}')).toBe(false);
    expect(d('{"trace":{"a":{"resourceSpans":[]}}}')).toBe(false);
  });
  it("parses {result:{resourceSpans}} and {trace:{resourceSpans|batches}}", async () => {
    expect(spanName(await parse(JSON.stringify({ result: { resourceSpans: [block] } })))).toEqual([
      "x",
    ]);
    expect(spanName(await parse(JSON.stringify({ trace: { resourceSpans: [block] } })))).toEqual([
      "x",
    ]);
    expect(spanName(await parse(JSON.stringify({ trace: { batches: [block] } })))).toEqual(["x"]);
    expect(spanName(await parse(JSON.stringify({ result: { batches: [] } })))).toEqual([]);
  });
  it("parses NDJSON, one result wrapper per line, chunk-size independent", async () => {
    const line = (n: string): string =>
      JSON.stringify({ result: { resourceSpans: [wrap([{ ...otlpSpan, name: n }])] } });
    const text = `${line("a")}\n${line("b")}\r\n\n${line("c")}\n`;
    for (const size of [1, 7, 9999]) {
      const r = await otlpTraces.parse(chunked(text, size), opts());
      expect(spanName(r)).toEqual(["a", "b", "c"]);
    }
    expect(spanName(await parse(`\ufeff${line("a")}${line("b")}`))).toEqual(["a", "b"]);
  });
  it("applies the caps across lines", async () => {
    const line = (i: number): string =>
      JSON.stringify({
        result: {
          resourceSpans: [
            wrap([{ ...otlpSpan, spanId: i.toString(16).padStart(16, "0"), name: `s${i}` }]),
          ],
        },
      });
    const d = traces(
      await parse(
        [1, 2, 3].map(line).join("\n"),
        opts({ limits: { ...FILE_LIMITS, maxSpansPerTrace: 2 } }),
      ),
    );
    expect(d.spans.map((s) => s.name)).toEqual(["s1", "s2"]);
    expect(d.truncation.hits).toEqual([{ limit: "maxSpansPerTrace", max: 2 }]);
  });
  it("E_PARSE when one line has no span array, or is not JSON", async () => {
    const ok = JSON.stringify({ result: { resourceSpans: [block] } });
    await expect(parse(`${ok}\n{"error":"boom"}\n`)).rejects.toMatchObject({
      diagnostics: [{ code: "E_PARSE" }],
    });
    await expect(parse(`${ok}\nnot json\n`)).rejects.toMatchObject({
      diagnostics: [{ code: "E_PARSE" }],
    });
    await expect(parse(`${ok}\n{"result":{"resourceSpans":[`)).rejects.toMatchObject({
      diagnostics: [{ code: "E_PARSE" }],
    });
  });
  it("a member named result inside a plain export is not misread as a block", async () => {
    const doc = '{"resourceSpans":[],"result":{"x":1}}';
    expect(spanName(await parse(doc))).toEqual([]);
  });
});

describe("otlp-traces review fixes", () => {
  const bad = (data: string) =>
    expect(parse(data)).rejects.toMatchObject({ diagnostics: [{ code: "E_PARSE" }] });
  const one = (s: Record<string, unknown>): string =>
    JSON.stringify({ resourceSpans: [wrap([s])] });

  it("E_PARSE when no resourceSpans/batches array exists", async () => {
    await bad('{"resourceSpans":null}');
    await bad('{"batches":{"a":1}}');
    await bad('{"foo":1}');
    await bad('{"data":null,"errors":[{"msg":"x"}]}');
    await bad("{}");
    await bad("");
    await bad("   \n");
    await bad('{"result":{"resourceSpans":null}}');
    await bad('{"result":null}');
  });
  it("an empty array with other members is fine", async () => {
    expect(spanName(await parse('{"foo":1,"resourceSpans":[],"bar":[1]}'))).toEqual([]);
  });
  it("E_PARSE for a resource block without scopeSpans (no instrumentationLibrarySpans alias)", async () => {
    await bad('{"resourceSpans":[{"resource":{}}]}');
    await bad('{"resourceSpans":[{}]}');
    await bad(
      JSON.stringify({
        resourceSpans: [{ instrumentationLibrarySpans: [{ spans: [otlpSpan] }] }],
      }),
    );
  });
  it("E_PARSE for a span or a scopeSpans entry that is not an object", async () => {
    await bad(JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [5] }] }] }));
    await bad(JSON.stringify({ resourceSpans: [{ scopeSpans: [7] }] }));
    await bad(JSON.stringify({ resourceSpans: [{ scopeSpans: [null] }] }));
  });
  it("timestamps: more than 20 digits is E_PARSE, 20 digits is fine", async () => {
    await bad(one({ ...otlpSpan, startTimeUnixNano: "1".repeat(21) }));
    await bad(one({ ...otlpSpan, startTimeUnixNano: "1", endTimeUnixNano: "9".repeat(21) }));
    const r = await parse(one({ ...otlpSpan, startTimeUnixNano: "1".repeat(20) }));
    expect(traces(r).spans[0]?.startNs).toBe(BigInt("1".repeat(20)));
  });
  it("clamps an end before the start to a zero-length span", async () => {
    const s = traces(
      await parse(one({ ...otlpSpan, startTimeUnixNano: "2000", endTimeUnixNano: "1000" })),
    ).spans[0];
    expect([s?.startNs, s?.endNs]).toEqual([2000n, 2000n]);
  });
  it("base64 ids must be canonical and exactly 16 / 8 bytes", async () => {
    const withIds = (traceId: string, spanId = otlpSpan.spanId): string =>
      one({ ...otlpSpan, traceId, spanId });
    await bad(withIds("W47/95gDgQPSabYzgT/GDB==")); // stray low bits: not what an encoder writes
    await bad(withIds("W47/95gDgQPSabYzgT/G")); // 15 bytes
    await bad(withIds("W47/95gDgQPSabYzgT/GDAAA")); // 17 bytes
    await bad(withIds("5b8efff798038103d269b633813fc60c", "7uGbfsPBsQ==")); // 7 bytes
    await bad(withIds("5b8efff798038103d269b633813fc60c", "7uGbfsPBsXR=")); // stray low bits
    const ok = traces(await parse(withIds("W47_95gDgQPSabYzgT_GDA", "7uGbfsPBsXQ"))).spans[0];
    expect([ok?.traceId, ok?.spanId]).toEqual([
      "5b8efff798038103d269b633813fc60c",
      "eee19b7ec3c1b174",
    ]);
  });
  it("empty parentSpanId means no parent; a non-string parentSpanId is E_PARSE", async () => {
    const s = traces(await parse(one({ ...otlpSpan, parentSpanId: "" }))).spans[0];
    expect(s?.parentId).toBeUndefined();
    await bad(one({ ...otlpSpan, parentSpanId: 5 }));
  });
  it("intValue: -0 → 0; a non-numeric intValue drops the attribute", async () => {
    const attrs = (
      await parse(
        one({
          ...otlpSpan,
          attributes: [
            { key: "z", value: { intValue: "-0" } },
            { key: "z2", value: { intValue: -0 } },
            { key: "bad", value: { intValue: "abc" } },
            { key: "bad2", value: { intValue: { x: 1 } } },
            { key: "bad3", value: { intValue: null } },
            { key: "ok", value: { intValue: "7" } },
          ],
        }),
      )
    ).dataset as { spans: Array<{ attrs: Record<string, unknown> }> };
    const a = attrs.spans[0]?.attrs ?? {};
    expect(Object.is(a["z"], 0)).toBe(true);
    expect(Object.is(a["z2"], 0)).toBe(true);
    expect(Object.keys(a)).toEqual(["ok", "z", "z2"]);
  });
});
