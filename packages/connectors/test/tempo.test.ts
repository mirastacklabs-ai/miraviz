import { describe, expect, it } from "vitest";
import { tempoConnector } from "../src/tempo.js";
import { CONNECTORS } from "../src/index.js";
import { TID, fails, get, h, otlpTrace, range, run } from "./trace-helpers.js";

const batches = (id = TID): unknown => {
  const t = otlpTrace(id) as { resourceSpans: unknown };
  return { batches: t.resourceSpans };
};
const ID2 = "1".repeat(32);
const ID3 = "2".repeat(32);
const hits = (...ids: string[]) => ({ traces: ids.map((traceID) => ({ traceID })) });
const SEARCH = { q: '{ resource.service.name = "web" }', start: "1700000000", end: "1700003600" };
const q = { traceql: SEARCH.q, limit: 2 } as const;
const sig = (limit: string) => ({ ...SEARCH, limit });

describe("tempo fetch", () => {
  it("is registered, not timeless", () => {
    expect(CONNECTORS.tempo).toBe(tempoConnector);
    expect(tempoConnector.timeless).toBe(false);
  });

  it("fetches by id with Accept json and parses `batches` as otlp-traces", async () => {
    const x = h("tempo", [
      {
        request: {
          method: "GET",
          path: `/api/traces/${TID}`,
          headers: { accept: "application/json" },
        },
        response: { status: 200, bodyJson: batches() },
      },
    ]);
    const r = await run(tempoConnector, x, { traceId: TID }, { range: null });
    x.fake.assertDone();
    expect(r.format).toBe("otlp-traces");
    expect(r.dataset.kind === "trace" && r.dataset.spans).toHaveLength(2);
  });

  it("accepts the v2 {trace:{…}} wrapper", async () => {
    const x = h("tempo", [
      get(`/api/traces/${TID}`, { status: 200, bodyJson: { trace: batches() } }),
    ]);
    expect((await run(tempoConnector, x, { traceId: TID })).dataset.kind).toBe("trace");
  });

  it("searches (q, limit + 1, start/end in integer seconds) then fetches each id", async () => {
    const x = h("tempo", [
      get("/api/search", { status: 200, bodyJson: hits(TID, ID2) }, sig("3")),
      get(`/api/traces/${TID}`, { status: 200, bodyJson: batches(TID) }),
      get(`/api/traces/${ID2}`, { status: 200, bodyJson: batches(ID2) }),
    ]);
    const r = await run(tempoConnector, x, q, { limits: { maxTracesPerSearch: 2 } });
    x.fake.assertDone();
    expect(r.truncation).toEqual({ truncated: false, hits: [] });
    const spans = r.dataset.kind === "trace" ? r.dataset.spans : [];
    expect(spans.map((s) => s.traceId)).toEqual([TID, TID, ID2, ID2]);
  });

  it("rounds the range outward to whole seconds", async () => {
    const x = h("tempo", [
      get(
        "/api/search",
        { status: 200, bodyJson: hits() },
        { ...SEARCH, limit: "3", start: "1700000000", end: "1700003601" },
      ),
    ]);
    await run(tempoConnector, x, q, {
      range: { ...range, fromMs: 1_700_000_000_999, toMs: 1_700_003_600_001 },
    });
    x.fake.assertDone();
  });

  it("an empty search is an empty, untruncated dataset", async () => {
    const x = h("tempo", [get("/api/search", { status: 200, bodyJson: { traces: [] } }, sig("3"))]);
    const r = await run(tempoConnector, x, q);
    expect(r.dataset.kind === "trace" && r.dataset.spans).toEqual([]);
    expect(r.truncation.truncated).toBe(false);
  });

  it("flags maxTracesPerSearch when the extra id comes back (fetched, then cut canonically)", async () => {
    const x = h("tempo", [
      get("/api/search", { status: 200, bodyJson: hits(TID, ID2, ID3) }, sig("3")),
      get(`/api/traces/${TID}`, { status: 200, bodyJson: batches(TID) }),
      get(`/api/traces/${ID2}`, { status: 200, bodyJson: batches(ID2) }),
      get(`/api/traces/${ID3}`, { status: 200, bodyJson: batches(ID3) }),
    ]);
    const r = await run(tempoConnector, x, q, { limits: { maxTracesPerSearch: 2 } });
    x.fake.assertDone();
    // the three traces start together, so the cut keeps the two smallest ids
    expect(
      r.dataset.kind === "trace" && [...new Set(r.dataset.spans.map((s) => s.traceId))],
    ).toEqual([TID, ID2]);
    expect(r.truncation).toEqual({
      truncated: true,
      hits: [{ limit: "maxTracesPerSearch", max: 2 }],
    });
  });

  it("flags maxSpansPerTrace from any fetched trace", async () => {
    const x = h("tempo", [
      get("/api/search", { status: 200, bodyJson: hits(TID) }, sig("3")),
      get(`/api/traces/${TID}`, { status: 200, bodyJson: batches(TID) }),
    ]);
    const r = await run(tempoConnector, x, q, { limits: { maxSpansPerTrace: 1 } });
    expect(r.truncation).toEqual({
      truncated: true,
      hits: [{ limit: "maxSpansPerTrace", max: 1 }],
    });
  });

  it("caps the sum of trace bodies at maxResponseBytes and flags truncation", async () => {
    const body = JSON.stringify(batches(TID));
    const x = h("tempo", [
      get("/api/search", { status: 200, bodyJson: hits(TID, ID2) }, sig("3")),
      get(`/api/traces/${TID}`, { status: 200, body }),
      get(`/api/traces/${ID2}`, { status: 200, body: JSON.stringify(batches(ID2)) }),
    ]);
    const r = await run(tempoConnector, x, q, {
      limits: { maxResponseBytes: body.length + 10, maxConcurrency: 1 },
    });
    expect(r.truncation.hits).toEqual([
      { limit: "maxTracesPerSearch", max: x.source.limits.maxTracesPerSearch },
    ]);
    expect(r.dataset.kind === "trace" && new Set(r.dataset.spans.map((s) => s.traceId)).size).toBe(
      1,
    );
  });

  it("fetches in batches of at most maxConcurrency", async () => {
    const ids = [TID, ID2, ID3];
    const x = h("tempo", [
      get("/api/search", { status: 200, bodyJson: hits(...ids) }, sig("4")),
      ...ids.map((id) => get(`/api/traces/${id}`, { status: 200, bodyJson: batches(id) })),
    ]);
    const r = await run(
      tempoConnector,
      x,
      { traceql: SEARCH.q, limit: 3 },
      { limits: { maxTracesPerSearch: 3, maxConcurrency: 2 } },
    );
    x.fake.assertDone();
    expect(r.truncation.truncated).toBe(false);
  });

  it("a missing trace is F_QUERY (404, backend text)", async () => {
    const x = h("tempo", [get(`/api/traces/${TID}`, { status: 404, body: "trace not found" })]);
    const e = await fails(run(tempoConnector, x, { traceId: TID }));
    expect(e.code).toBe("F_QUERY");
    expect(e.status).toBe(404);
    expect(e.message).toContain("trace not found");
  });

  it("a TraceQL error is F_QUERY with the message cut to 300 and sanitized", async () => {
    const x = h("tempo", [
      get(
        "/api/search",
        { status: 400, body: "parse error \u001b[0m " + "y".repeat(400) },
        sig("3"),
      ),
    ]);
    const e = await fails(run(tempoConnector, x, q));
    expect(e.code).toBe("F_QUERY");
    expect(e.message.length).toBeLessThanOrEqual(300);
    expect(e.message).not.toContain("\u001b");
  });

  it.each([
    [401, "F_AUTH"],
    [403, "F_AUTH"],
    [502, "F_UNREACHABLE"],
    [503, "F_UNREACHABLE"],
    [504, "F_TIMEOUT"],
  ])("HTTP %i is %s", async (status, code) => {
    const x = h("tempo", [get("/api/search", { status, body: "x" }, sig("3"))]);
    expect((await fails(run(tempoConnector, x, q))).code).toBe(code);
  });

  it("F_UNREACHABLE, F_TIMEOUT and F_LIMIT", async () => {
    expect(
      (
        await fails(
          run(
            tempoConnector,
            h("tempo", [get(`/api/traces/${TID}`, { networkError: "ECONNREFUSED" })]),
            { traceId: TID },
          ),
        )
      ).code,
    ).toBe("F_UNREACHABLE");
    expect(
      (
        await fails(
          run(
            tempoConnector,
            h("tempo", [get(`/api/traces/${TID}`, { delayMs: 500 })], {
              limits: { timeoutMs: 50 },
            }),
            { traceId: TID },
          ),
        )
      ).code,
    ).toBe("F_TIMEOUT");
    expect(
      (
        await fails(
          run(
            tempoConnector,
            h("tempo", [get(`/api/traces/${TID}`, { body: "x".repeat(2000) })], {
              limits: { maxResponseBytes: 1000 },
            }),
            { traceId: TID },
          ),
        )
      ).code,
    ).toBe("F_LIMIT");
  });

  it("an unparsable or malformed search response is F_QUERY", async () => {
    expect(
      (
        await fails(
          run(tempoConnector, h("tempo", [get("/api/search", { body: "<html>" }, sig("3"))]), q),
        )
      ).code,
    ).toBe("F_QUERY");
    expect(
      (
        await fails(
          run(
            tempoConnector,
            h("tempo", [
              get("/api/search", { bodyJson: { traces: [{ traceID: "../x" }] } }, sig("3")),
            ]),
            q,
          ),
        )
      ).code,
    ).toBe("F_QUERY");
  });

  it("never leaks the secret", async () => {
    const x = h(
      "tempo",
      [get(`/api/traces/${TID}`, { status: 500, body: "bad key key-SECRET-9" })],
      { auth: { type: "bearer", tokenEnv: "T" } },
      { T: "key-SECRET-9" },
    );
    const e = await fails(run(tempoConnector, x, { traceId: TID }));
    expect(e.message).not.toContain("key-SECRET-9");
  });

  it("validates before any request", async () => {
    const x = h("tempo", []);
    expect((await fails(run(tempoConnector, x, { traceId: "zz" }))).code).toBe("F_QUERY");
    expect((await fails(run(tempoConnector, x, { traceql: "", limit: 1 }))).code).toBe("F_QUERY");
    expect((await fails(run(tempoConnector, x, q, { range: null }))).code).toBe("F_QUERY");
    expect((await fails(run(tempoConnector, x, q, { range: { ...range, toMs: 0 } }))).code).toBe(
      "F_QUERY",
    );
    expect(x.fake.calls).toEqual([]);
  });
});

describe("tempo probe", () => {
  const p = (x: ReturnType<typeof h>) =>
    tempoConnector.probe(x.source, x.http, new AbortController().signal);
  it("ok only on the body `echo`", async () => {
    const ok = h("tempo", [get("/api/echo", { status: 200, body: "echo" })]);
    expect((await p(ok)).ok).toBe(true);
    const bad = await p(h("tempo", [get("/api/echo", { status: 200, body: "<html>hi</html>" })]));
    expect(bad).toMatchObject({ ok: false, error: { code: "F_QUERY" } });
  });
  it("maps failures without throwing", async () => {
    expect(await p(h("tempo", [get("/api/echo", { status: 401, body: "no" })]))).toMatchObject({
      ok: false,
      error: { code: "F_AUTH" },
    });
    expect(await p(h("tempo", [get("/api/echo", { networkError: "ECONNREFUSED" })]))).toMatchObject(
      { ok: false, error: { code: "F_UNREACHABLE" } },
    );
  });
});
