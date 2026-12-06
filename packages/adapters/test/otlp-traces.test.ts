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
