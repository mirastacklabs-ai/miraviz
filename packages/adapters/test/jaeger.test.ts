import { describe, expect, it } from "vitest";
import { FILE_LIMITS } from "@miraviz/core";
import { jaeger } from "../src/formats/jaeger.js";
import { chunked, fixture, head, opts, traces, view } from "./trace-util.js";

const parse = async (data: Uint8Array | string, o = opts()) => jaeger.parse(chunked(data), o);

describe("jaeger detect", () => {
  it("matches data[0].spans only", () => {
    expect(jaeger.detect({ head: head(fixture("jaeger-query.json")) })).toBe(true);
    expect(jaeger.detect({ head: head('{"data":[{"traceID":"1","spans":[]}]}') })).toBe(true);
    expect(jaeger.detect({ head: head('{"data":[]}') })).toBe(false);
    expect(jaeger.detect({ head: head('{"data":{"result":[]}}') })).toBe(false);
    expect(jaeger.detect({ head: head('{"data":[{"x":1}]}') })).toBe(false);
    expect(jaeger.detect({ head: head("[]") })).toBe(false);
    expect(jaeger.detect({ head: head("") })).toBe(false);
  });
  it("tolerates a truncated head", () => {
    expect(
      jaeger.detect({ head: head('{"data":[{"traceID":"1","spans":[{"traceID":"1","spanI') }),
    ).toBe(true);
    expect(jaeger.detect({ head: head('{"data":[{"traceID":"1","proc') })).toBe(false);
  });
});

describe("jaeger parse", () => {
  it("maps ids, parents, services, status and µs → ns", async () => {
    const r = await parse(fixture("jaeger-query.json"));
    expect(r.format).toBe("jaeger");
    const d = traces(r);
    expect(d.truncation.truncated).toBe(false);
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
        svc: "postgres",
        a: 1700000000010000000n,
        b: 1700000000020000000n,
        st: "unset",
      },
      {
        t: "5b8efff798038103d269b633813fc60c",
        s: "eee19b7ec3c1b176",
        p: undefined,
        n: "inline",
        svc: "inline-svc",
        a: 1700000000030000000n,
        b: 1700000000031000000n,
        st: "error",
      },
      {
        t: "1234567890abcdef",
        s: "00000000000000ab",
        p: undefined,
        n: "short",
        svc: "",
        a: 1700000001000000000n,
        b: 1700000001000005000n,
        st: "unset",
      },
    ]);
  });
  it("flattens tag types, drops the error tag, survives __proto__", async () => {
    const d = traces(await parse(fixture("jaeger-query.json")));
    const a = (d.spans[0] as { attrs: Record<string, unknown> }).attrs;
    expect(Object.getPrototypeOf(a)).toBeNull();
    expect(Object.keys(a)).toEqual([...Object.keys(a)].sort());
    expect(a["http.status_code"]).toBe(500);
    expect(a["big"]).toBe(42);
    expect(a["ratio"]).toBe(0.25);
    expect(a["cached"]).toBe(true);
    expect(a["span.kind"]).toBe("server");
    expect(a["blob"]).toBe("AQID");
    expect("error" in a).toBe(false);
    expect(a["__proto__"]).toBe("polluted");
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });
  it("reads otel.status_code case-insensitively and keeps it out of attrs", async () => {
    const doc = (v: string) =>
      JSON.stringify({
        data: [
          {
            traceID: "1234567890abcdef1234567890abcdef",
            processes: { p1: { serviceName: "s", tags: [] } },
            spans: [
              {
                traceID: "1234567890abcdef1234567890abcdef",
                spanID: "00000000000000a1",
                operationName: "o",
                startTime: 1,
                duration: 1,
                processID: "p1",
                tags: [{ key: "otel.status_code", type: "string", value: v }],
              },
            ],
          },
        ],
      });
    const st = async (v: string) => {
      const sp = traces(await parse(doc(v))).spans[0] as { status: string; attrs: object };
      expect(Object.keys(sp.attrs)).toEqual([]);
      return sp.status;
    };
    expect(await st("error")).toBe("error");
    expect(await st("Error")).toBe("error");
    expect(await st("ok")).toBe("ok");
    expect(await st("unset")).toBe("unset");
  });
  it('treats error="true" (string) as error and error=false as unset', async () => {
    const d = traces(await parse(fixture("jaeger-query.json")));
    expect(d.spans.map((s) => s.status)).toEqual(["error", "unset", "error", "unset"]);
    const doc = {
      data: [
        {
          spans: [
            {
              traceID: "a".repeat(32),
              spanID: "b".repeat(16),
              operationName: "x",
              startTime: 1,
              tags: [{ key: "error", type: "string", value: "true" }],
            },
          ],
          processes: {},
        },
      ],
    };
    expect(traces(await parse(JSON.stringify(doc))).spans[0]?.status).toBe("error");
  });
  it("parses the Jaeger UI export shape (no total/limit members)", async () => {
    const doc = {
      data: [
        {
          traceID: "a".repeat(32),
          spans: [
            {
              traceID: "a".repeat(32),
              spanID: "b".repeat(16),
              operationName: "x",
              startTime: 2,
              duration: 3,
              processID: "p1",
            },
          ],
          processes: { p1: { serviceName: "s" } },
        },
      ],
    };
    const s = traces(await parse(JSON.stringify(doc))).spans[0];
    expect([s?.service, s?.startNs, s?.endNs]).toEqual(["s", 2000n, 5000n]);
  });
  it("applies span and trace caps in input order", async () => {
    const mk = (t: string, n: number) => ({
      traceID: t,
      spans: Array.from({ length: n }, (_v, i) => ({
        traceID: t,
        spanID: (i + 1).toString(16).padStart(16, "0"),
        operationName: `${t}-${i}`,
        startTime: 1,
      })),
      processes: {},
    });
    const doc = JSON.stringify({
      data: [mk("a".repeat(32), 3), mk("b".repeat(32), 1), mk("c".repeat(32), 1)],
    });
    const d = traces(
      await parse(
        doc,
        opts({ limits: { ...FILE_LIMITS, maxSpansPerTrace: 2, maxTracesPerSearch: 2 } }),
      ),
    );
    expect(d.spans.map((s) => s.name)).toEqual([
      `${"a".repeat(32)}-0`,
      `${"a".repeat(32)}-1`,
      `${"b".repeat(32)}-0`,
    ]);
    expect(d.truncation).toEqual({
      truncated: true,
      hits: [
        { limit: "maxSpansPerTrace", max: 2 },
        { limit: "maxTracesPerSearch", max: 2 },
      ],
    });
  });
  it("streams one trace at a time and is chunk-size independent", async () => {
    const buf = fixture("jaeger-query.json");
    const a = traces(await jaeger.parse(chunked(buf, 2), opts()));
    const b = traces(await jaeger.parse(chunked(buf, 9999), opts()));
    expect(a.spans.map(view)).toEqual(b.spans.map(view));
  });
});

describe("jaeger errors", () => {
  const bad = (data: string, o = opts()) =>
    expect(parse(data, o)).rejects.toMatchObject({ diagnostics: [{ code: "E_PARSE" }] });
  const span = {
    traceID: "a".repeat(32),
    spanID: "b".repeat(16),
    operationName: "x",
    startTime: 1,
  };
  const doc = (s: Record<string, unknown>): string =>
    JSON.stringify({ data: [{ spans: [s], processes: {} }] });

  it("E_PARSE on malformed JSON", () => bad('{"data":[{"spans":['));
  it("E_PARSE when the top level is not an object", () => bad("[1]"));
  it("E_PARSE when a trace is not an object or has no spans", async () => {
    await bad('{"data":[3]}');
    await bad('{"data":[{"traceID":"a"}]}');
  });
  it("E_PARSE for bad ids", async () => {
    await bad(doc({ ...span, traceID: "xyz!" }));
    await bad(doc({ ...span, spanID: "" }));
    await bad(doc({ ...span, references: [{ refType: "CHILD_OF", spanID: "??" }] }));
    await bad(doc({ ...span, traceID: "a".repeat(33) }));
  });
  it("E_PARSE for a missing or invalid startTime", async () => {
    await bad(doc({ ...span, startTime: undefined }));
    await bad(doc({ ...span, duration: "x" }));
  });
  it("E_FILE_TOO_LARGE past maxBytes", async () => {
    await expect(parse(fixture("jaeger-query.json"), opts({ maxBytes: 64 }))).rejects.toMatchObject(
      {
        diagnostics: [{ code: "E_FILE_TOO_LARGE" }],
      },
    );
  });
});

describe("jaeger review fixes", () => {
  const bad = (data: string) =>
    expect(parse(data)).rejects.toMatchObject({ diagnostics: [{ code: "E_PARSE" }] });
  const sp = {
    traceID: "a".repeat(32),
    spanID: "b".repeat(16),
    operationName: "x",
    startTime: 1,
  };
  const one = (s: Record<string, unknown>, processes: unknown = {}): string =>
    JSON.stringify({ data: [{ spans: [s], processes }] });
  const first = async (data: string) => traces(await parse(data)).spans[0];

  it("E_PARSE for a wrong-shaped document", async () => {
    await bad('{"data":null,"errors":[{"code":404,"msg":"trace not found"}]}');
    await bad('{"foo":1}');
    await bad('{"data":{"spans":[]}}');
    await bad("{}");
    await bad("");
  });
  it("an empty result with the usual extra members is fine", async () => {
    const d = traces(await parse('{"data":[],"total":0,"limit":0,"offset":0,"errors":null}'));
    expect(d.spans).toEqual([]);
  });
  it("E_PARSE for trailing data after the document", () => bad('{"data":[]}{"data":[]}'));
  it("E_PARSE for a span that is not an object, or spans that is not an array", async () => {
    await bad(JSON.stringify({ data: [{ spans: [4], processes: {} }] }));
    await bad(JSON.stringify({ data: [{ spans: [null] }] }));
    await bad(JSON.stringify({ data: [{ spans: {}, processes: {} }] }));
    await bad(JSON.stringify({ data: [{ spans: "x" }] }));
  });
  it("E_PARSE for a bad startTime or duration", async () => {
    await bad(one({ ...sp, startTime: "1".repeat(21) }));
    await bad(one({ ...sp, startTime: 1.5 }));
    await bad(one({ ...sp, startTime: 1e20 }));
    await bad(one({ ...sp, startTime: -1 }));
    await bad(one({ ...sp, duration: -5 }));
    await bad(one({ ...sp, duration: 2.5 }));
    await bad(one({ ...sp, duration: "9".repeat(21) }));
    await bad(one({ ...sp, duration: null }));
    await bad(one({ ...sp, duration: true }));
  });
  it("E_PARSE for an empty reference spanID", async () => {
    await bad(one({ ...sp, references: [{ refType: "CHILD_OF", spanID: "" }] }));
  });
  it("D-22: hex ids up to 32/16 chars stay lowercase and unpadded; base64 must be exact", async () => {
    const s = await first(
      one({ ...sp, traceID: "ABCD", spanID: "F", references: [{ spanID: "A1" }] }),
    );
    expect([s?.traceId, s?.spanId, s?.parentId]).toEqual(["abcd", "f", "a1"]);
    await bad(one({ ...sp, traceID: "a".repeat(33) }));
    await bad(one({ ...sp, spanID: "b".repeat(17) }));
    const b64 = await first(one({ ...sp, traceID: "W47_95gDgQPSabYzgT_GDA" }));
    expect(b64?.traceId).toBe("5b8efff798038103d269b633813fc60c");
    await bad(one({ ...sp, traceID: "W47_95gDgQPSabYzgT_GDB" }));
    await bad(one({ ...sp, traceID: "W47_95gDgQPSabYzgT_G" }));
  });
  it("int64 tags: a number only when exactly representable, else the digits", async () => {
    const s = await first(
      one({
        ...sp,
        tags: [
          { key: "a", type: "int64", value: "42" },
          { key: "b", type: "int64", value: "9223372036854775807" },
          { key: "c", type: "int64", value: 9007199254740992 },
          { key: "d", type: "int64", value: 7 },
          { key: "e", type: "int64", value: "-0" },
          { key: "f", type: "int64", value: "-9007199254740993" },
        ],
      }),
    );
    expect(s?.attrs).toEqual({
      a: 42,
      b: "9223372036854775807",
      c: "9007199254740992",
      d: 7,
      e: 0,
      f: "-9007199254740993",
    });
  });
  it("drops tags without a value (missing or null), keeps falsy values", async () => {
    const s = await first(
      one({
        ...sp,
        tags: [
          { key: "none", type: "string" },
          { key: "nil", type: "string", value: null },
          { key: "i", type: "int64" },
          { key: "f", type: "float64", value: null },
          { key: "b", type: "bool", value: false },
          { key: "z", type: "string", value: "" },
          { key: "n", type: "float64", value: 0 },
        ],
      }),
    );
    expect(s?.attrs).toEqual({ b: false, n: 0, z: "" });
  });
  it("service: processes[processID] first, then the inline process", async () => {
    const both = await first(
      one(
        { ...sp, processID: "p1", process: { serviceName: "inline" } },
        { p1: { serviceName: "mapped" } },
      ),
    );
    expect(both?.service).toBe("mapped");
    const inlineOnly = await first(one({ ...sp, process: { serviceName: "inline" } }));
    expect(inlineOnly?.service).toBe("inline");
    const unknownId = await first(
      one(
        { ...sp, processID: "p9", process: { serviceName: "inline" } },
        { p1: { serviceName: "m" } },
      ),
    );
    expect(unknownId?.service).toBe("inline");
  });
});
