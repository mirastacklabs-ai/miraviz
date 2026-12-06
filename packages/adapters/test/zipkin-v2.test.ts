import { describe, expect, it } from "vitest";
import { FILE_LIMITS } from "@miraviz/core";
import { zipkinV2 } from "../src/formats/zipkin-v2.js";
import { chunked, fixture, head, opts, traces, view } from "./trace-util.js";

const parse = async (data: Uint8Array | string, o = opts()) => zipkinV2.parse(chunked(data), o);

describe("zipkin-v2 detect", () => {
  it("matches flat and nested arrays with traceId + localEndpoint", () => {
    expect(zipkinV2.detect({ head: head(fixture("zipkin-flat.json")) })).toBe(true);
    expect(zipkinV2.detect({ head: head(fixture("zipkin-nested.json")) })).toBe(true);
    expect(zipkinV2.detect({ head: head('[{"traceId":"1","id":"2"}]') })).toBe(false);
    expect(zipkinV2.detect({ head: head('[{"localEndpoint":{}}]') })).toBe(false);
    expect(zipkinV2.detect({ head: head('{"traceId":"1","localEndpoint":{}}') })).toBe(false);
    expect(zipkinV2.detect({ head: head("[]") })).toBe(false);
    expect(zipkinV2.detect({ head: head("[[]]") })).toBe(false);
    expect(zipkinV2.detect({ head: head("") })).toBe(false);
  });
});

describe("zipkin-v2 parse", () => {
  it("maps a flat array", async () => {
    const r = await parse(fixture("zipkin-flat.json"));
    expect(r.format).toBe("zipkin-v2");
    const d = traces(r);
    expect(d.spans.map(view)).toEqual([
      {
        t: "5b8efff798038103d269b633813fc60c",
        s: "eee19b7ec3c1b174",
        p: undefined,
        n: "get /cart",
        svc: "checkout",
        a: 1700000000000000000n,
        b: 1700000000050000000n,
        st: "error",
      },
      {
        t: "5b8efff798038103d269b633813fc60c",
        s: "eee19b7ec3c1b175",
        p: "eee19b7ec3c1b174",
        n: "query",
        svc: "postgres",
        a: 1700000000010000000n,
        b: 1700000000020000000n,
        st: "unset",
      },
      {
        t: "1234567890abcdef",
        s: "00000000000000ab",
        p: undefined,
        n: "",
        svc: "short",
        a: 1700000001000000000n,
        b: 1700000001000000000n,
        st: "unset",
      },
    ]);
  });
  it("maps tags to attrs, consuming the error tag, safe against __proto__", async () => {
    const d = traces(await parse(fixture("zipkin-flat.json")));
    const a = (d.spans[0] as { attrs: Record<string, unknown> }).attrs;
    expect(Object.getPrototypeOf(a)).toBeNull();
    expect(Object.keys(a)).toEqual(["__proto__", "http.method"]);
    expect(a["http.method"]).toBe("GET");
    expect(a["__proto__"]).toBe("polluted");
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    expect((d.spans[1] as { attrs: Record<string, unknown> }).attrs["db.rows"]).toBe("3");
  });
  it("maps nested Span[][] in input order, and an empty error tag is still an error", async () => {
    const d = traces(await parse(fixture("zipkin-nested.json")));
    expect(d.spans.map((s) => [s.traceId, s.spanId, s.status, s.service])).toEqual([
      ["5b8efff798038103d269b633813fc60c", "eee19b7ec3c1b174", "unset", "s1"],
      ["5b8efff798038103d269b633813fc60c", "eee19b7ec3c1b175", "error", "s2"],
      ["00000000000000000000000000000002", "0000000000000002", "unset", "s3"],
    ]);
  });
  it("caps spans per trace and traces", async () => {
    const mk = (t: number, i: number) => ({
      traceId: t.toString(16).padStart(32, "0"),
      id: i.toString(16).padStart(16, "0"),
      name: `s${i}`,
      timestamp: 1,
      localEndpoint: { serviceName: "x" },
    });
    const doc = JSON.stringify([[mk(1, 1), mk(1, 2), mk(1, 3)], [mk(2, 4)], [mk(3, 5)]]);
    const d = traces(
      await parse(
        doc,
        opts({ limits: { ...FILE_LIMITS, maxSpansPerTrace: 2, maxTracesPerSearch: 2 } }),
      ),
    );
    expect(d.spans.map((s) => s.name)).toEqual(["s1", "s2", "s4"]);
    expect(d.truncation.hits.map((h) => h.limit)).toEqual([
      "maxSpansPerTrace",
      "maxTracesPerSearch",
    ]);
  });
  it("is chunk-size independent", async () => {
    const buf = fixture("zipkin-nested.json");
    const a = traces(await zipkinV2.parse(chunked(buf, 1), opts()));
    const b = traces(await zipkinV2.parse(chunked(buf, 9999), opts()));
    expect(a.spans.map(view)).toEqual(b.spans.map(view));
  });
  it("parses an empty array", async () => {
    expect(traces(await parse("[]")).spans).toEqual([]);
  });
});

describe("zipkin-v2 errors", () => {
  const bad = (data: string, o = opts()) =>
    expect(parse(data, o)).rejects.toMatchObject({ diagnostics: [{ code: "E_PARSE" }] });
  const span = { traceId: "a".repeat(32), id: "b".repeat(16), timestamp: 1 };

  it("E_PARSE on malformed JSON", () => bad('[{"traceId":'));
  it("E_PARSE when the top level is not an array", () => bad('{"traceId":"a"}'));
  it("E_PARSE when a span is not an object", async () => {
    await bad("[1]");
    await bad("[[1]]");
  });
  it("E_PARSE for bad ids", async () => {
    await bad(JSON.stringify([{ ...span, traceId: "ZZ top" }]));
    await bad(JSON.stringify([{ ...span, id: undefined }]));
    await bad(JSON.stringify([{ ...span, parentId: "###" }]));
  });
  it("E_PARSE for a missing timestamp", async () => {
    await bad(JSON.stringify([{ ...span, timestamp: undefined }]));
    await bad(JSON.stringify([{ ...span, duration: -5 }]));
  });
  it("E_FILE_TOO_LARGE past maxBytes", async () => {
    await expect(parse(fixture("zipkin-flat.json"), opts({ maxBytes: 50 }))).rejects.toMatchObject({
      diagnostics: [{ code: "E_FILE_TOO_LARGE" }],
    });
  });
});

describe("zipkin-v2 review fixes", () => {
  const bad = (data: string) =>
    expect(parse(data)).rejects.toMatchObject({ diagnostics: [{ code: "E_PARSE" }] });
  const span = { traceId: "a".repeat(32), id: "b".repeat(16), timestamp: 1 };

  it("E_PARSE for a wrong-shaped document", async () => {
    await bad('{"foo":1}');
    await bad('{"data":null,"errors":[]}');
    await bad("null");
    await bad("7");
    await bad("");
  });
  it("E_PARSE for timestamp magnitude", async () => {
    await bad(JSON.stringify([{ ...span, timestamp: "1".repeat(21) }]));
    await bad(JSON.stringify([{ ...span, timestamp: 1.5 }]));
    await bad(JSON.stringify([{ ...span, timestamp: 1e20 }]));
    await bad(JSON.stringify([{ ...span, duration: 0.5 }]));
  });
  it("keeps a span with no timestamp as E_PARSE (contract-literal)", () =>
    bad(JSON.stringify([{ traceId: span.traceId, id: span.id }])));
  it("D-22: short hex ids stay lowercase, unpadded; bad base64 is E_PARSE", async () => {
    const s = traces(
      await parse(
        JSON.stringify([{ ...span, traceId: "ABCDEF0123456789", id: "AB", parentId: "C" }]),
      ),
    ).spans[0];
    expect([s?.traceId, s?.spanId, s?.parentId]).toEqual(["abcdef0123456789", "ab", "c"]);
    await bad(JSON.stringify([{ ...span, traceId: "a".repeat(33) }]));
    await bad(JSON.stringify([{ ...span, id: "b".repeat(17) }]));
    await bad(JSON.stringify([{ ...span, id: "7uGbfsPBsXR=" }]));
  });
  it("empty parentId means no parent; a non-string parentId is E_PARSE", async () => {
    const s = traces(await parse(JSON.stringify([{ ...span, parentId: "" }]))).spans[0];
    expect(s?.parentId).toBeUndefined();
    await bad(JSON.stringify([{ ...span, parentId: 5 }]));
  });
  it("keeps both halves of a shared span (same traceId and id), in input order", async () => {
    const doc = JSON.stringify([
      { ...span, kind: "CLIENT", name: "client", localEndpoint: { serviceName: "a" } },
      {
        ...span,
        kind: "SERVER",
        shared: true,
        name: "server",
        localEndpoint: { serviceName: "b" },
      },
    ]);
    const d = traces(await parse(doc));
    expect(d.spans.map((s) => [s.spanId, s.name, s.service])).toEqual([
      ["b".repeat(16), "client", "a"],
      ["b".repeat(16), "server", "b"],
    ]);
  });
});
