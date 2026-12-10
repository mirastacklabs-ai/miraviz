import { describe, expect, it } from "vitest";
import { zipkinConnector } from "../src/zipkin.js";
import { CONNECTORS } from "../src/index.js";
import { TID, fails, get, h, range, run } from "./trace-helpers.js";

const span = (traceId: string, id: string, parentId?: string, error = false): unknown => ({
  traceId,
  id,
  ...(parentId ? { parentId } : {}),
  name: "get",
  timestamp: 1_700_000_000_000_000,
  duration: 5000,
  localEndpoint: { serviceName: "web" },
  tags: error ? { error: "boom", "http.method": "GET" } : {},
});
const trace = (id: string): unknown[] => [
  span(id, "a".repeat(16), undefined, true),
  span(id, "b".repeat(16), "a".repeat(16)),
];
const ID2 = "1".repeat(32);
const ID3 = "2".repeat(32);
const SEARCH = { serviceName: "web", endTs: "1700003600000", lookback: "3600000" };
const q = { serviceName: "web", limit: 2 } as const;

describe("zipkin fetch", () => {
  it("is registered, not timeless", () => {
    expect(CONNECTORS.zipkin).toBe(zipkinConnector);
    expect(zipkinConnector.timeless).toBe(false);
  });

  it("fetches by id as zipkin-v2", async () => {
    const x = h("zipkin", [get(`/api/v2/trace/${TID}`, { status: 200, bodyJson: trace(TID) })]);
    const r = await run(zipkinConnector, x, { traceId: TID }, { range: null });
    x.fake.assertDone();
    expect(r.format).toBe("zipkin-v2");
    const spans = r.dataset.kind === "trace" ? r.dataset.spans : [];
    expect(spans.map((s) => s.status)).toEqual(["error", "unset"]);
  });

  it("searches with serviceName, spanName, limit + 1, endTs and lookback in ms", async () => {
    const x = h("zipkin", [
      get(
        "/api/v2/traces",
        { status: 200, bodyJson: [trace(TID), trace(ID2)] },
        { ...SEARCH, spanName: "get", limit: "3" },
      ),
    ]);
    const r = await run(
      zipkinConnector,
      x,
      { ...q, spanName: "get" },
      { limits: { maxTracesPerSearch: 2 } },
    );
    x.fake.assertDone();
    expect(r.format).toBe("zipkin-v2");
    expect(r.truncation.truncated).toBe(false);
  });

  it("omits spanName when absent", async () => {
    const x = h("zipkin", [
      get("/api/v2/traces", { status: 200, bodyJson: [] }, { ...SEARCH, limit: "3" }),
    ]);
    const r = await run(zipkinConnector, x, q);
    x.fake.assertDone();
    expect(r.dataset.kind === "trace" && r.dataset.spans).toEqual([]);
  });

  it("flags maxTracesPerSearch on the extra trace and maxSpansPerTrace", async () => {
    const x = h("zipkin", [
      get(
        "/api/v2/traces",
        { status: 200, bodyJson: [trace(TID), trace(ID2), trace(ID3)] },
        { ...SEARCH, limit: "3" },
      ),
    ]);
    const r = await run(zipkinConnector, x, q, {
      limits: { maxTracesPerSearch: 2, maxSpansPerTrace: 1 },
    });
    expect(r.truncation.hits).toEqual([
      { limit: "maxSpansPerTrace", max: 1 },
      { limit: "maxTracesPerSearch", max: 2 },
    ]);
  });

  it("D-189: spans without a timestamp survive finishTraces as one summed count (by id and search)", async () => {
    const nt = (t: string, id: string): unknown => ({
      traceId: t,
      id,
      localEndpoint: { serviceName: "web" },
    });
    const byId = h("zipkin", [
      get(`/api/v2/trace/${TID}`, {
        status: 200,
        bodyJson: [...trace(TID), nt(TID, "c".repeat(16))],
      }),
    ]);
    const r1 = await run(zipkinConnector, byId, { traceId: TID }, { range: null });
    expect(r1.truncation).toEqual({
      truncated: true,
      hits: [{ limit: "spansWithoutTimestamp", max: 1 }],
    });
    const search = h("zipkin", [
      get(
        "/api/v2/traces",
        {
          status: 200,
          bodyJson: [
            [...trace(TID), nt(TID, "c".repeat(16))],
            [nt(ID2, "d".repeat(16)), ...trace(ID2)],
          ],
        },
        { ...SEARCH, limit: "3" },
      ),
    ]);
    const r2 = await run(zipkinConnector, search, q, { limits: { maxSpansPerTrace: 2 } });
    expect(r2.truncation.hits).toEqual([{ limit: "spansWithoutTimestamp", max: 2 }]);
    expect(r2.dataset.kind === "trace" && r2.dataset.truncation).toEqual(r2.truncation);
  });

  it("D-189: a body where no span has a timestamp is F_QUERY", async () => {
    const x = h("zipkin", [
      get(`/api/v2/trace/${TID}`, {
        status: 200,
        bodyJson: [{ traceId: TID, id: "a".repeat(16), localEndpoint: { serviceName: "web" } }],
      }),
    ]);
    expect((await fails(run(zipkinConnector, x, { traceId: TID }))).code).toBe("F_QUERY");
  });

  it("a missing trace is F_QUERY (404)", async () => {
    const x = h("zipkin", [get(`/api/v2/trace/${TID}`, { status: 404, body: `${TID} not found` })]);
    const e = await fails(run(zipkinConnector, x, { traceId: TID }));
    expect(e).toMatchObject({ code: "F_QUERY", status: 404 });
    expect(e.message).toContain("not found");
  });

  it("an empty by-id answer is F_QUERY not found", async () => {
    const x = h("zipkin", [get(`/api/v2/trace/${TID}`, { status: 200, bodyJson: [] })]);
    expect((await fails(run(zipkinConnector, x, { traceId: TID }))).code).toBe("F_QUERY");
  });

  it("a backend 400 is F_QUERY, message cut to 300", async () => {
    const x = h("zipkin", [
      get(
        "/api/v2/traces",
        { status: 400, body: "limit invalid " + "z".repeat(400) },
        { ...SEARCH, limit: "3" },
      ),
    ]);
    const e = await fails(run(zipkinConnector, x, q));
    expect(e.code).toBe("F_QUERY");
    expect(e.message.length).toBeLessThanOrEqual(300);
  });

  it.each([
    [401, "F_AUTH"],
    [403, "F_AUTH"],
    [502, "F_UNREACHABLE"],
    [503, "F_UNREACHABLE"],
    [504, "F_TIMEOUT"],
  ])("HTTP %i is %s", async (status, code) => {
    const x = h("zipkin", [
      get("/api/v2/traces", { status, body: "x" }, { ...SEARCH, limit: "3" }),
    ]);
    expect((await fails(run(zipkinConnector, x, q))).code).toBe(code);
  });

  it("F_UNREACHABLE, F_TIMEOUT, F_LIMIT and unparsable body", async () => {
    expect(
      (
        await fails(
          run(
            zipkinConnector,
            h("zipkin", [get(`/api/v2/trace/${TID}`, { networkError: "ECONNRESET" })]),
            { traceId: TID },
          ),
        )
      ).code,
    ).toBe("F_UNREACHABLE");
    expect(
      (
        await fails(
          run(
            zipkinConnector,
            h("zipkin", [get(`/api/v2/trace/${TID}`, { delayMs: 500 })], {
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
            zipkinConnector,
            h("zipkin", [get(`/api/v2/trace/${TID}`, { body: "x".repeat(2000) })], {
              limits: { maxResponseBytes: 1000 },
            }),
            { traceId: TID },
          ),
        )
      ).code,
    ).toBe("F_LIMIT");
    expect(
      (
        await fails(
          run(zipkinConnector, h("zipkin", [get(`/api/v2/trace/${TID}`, { body: "<html>" })]), {
            traceId: TID,
          }),
        )
      ).code,
    ).toBe("F_QUERY");
  });

  it("never leaks the secret", async () => {
    const x = h(
      "zipkin",
      [get(`/api/v2/trace/${TID}`, { status: 500, body: "bad pw pw-SECRET-7" })],
      { auth: { type: "basic", userEnv: "U", passwordEnv: "P" } },
      { U: "u1", P: "pw-SECRET-7" },
    );
    const e = await fails(run(zipkinConnector, x, { traceId: TID }));
    expect(e.message).not.toContain("pw-SECRET-7");
    expect(x.fake.calls[0]?.headers["authorization"]).toMatch(/^Basic /);
  });

  it("validates before any request", async () => {
    const x = h("zipkin", []);
    expect((await fails(run(zipkinConnector, x, { traceId: "g".repeat(16) }))).code).toBe(
      "F_QUERY",
    );
    expect((await fails(run(zipkinConnector, x, { serviceName: "", limit: 1 }))).code).toBe(
      "F_QUERY",
    );
    expect((await fails(run(zipkinConnector, x, q, { range: null }))).code).toBe("F_QUERY");
    expect((await fails(run(zipkinConnector, x, q, { range: { ...range, stepMs: 0 } }))).code).toBe(
      "F_QUERY",
    );
    expect(x.fake.calls).toEqual([]);
  });
});

describe("zipkin probe", () => {
  const p = (x: ReturnType<typeof h>) =>
    zipkinConnector.probe(x.source, x.http, new AbortController().signal);
  it("ok only on a JSON array", async () => {
    expect((await p(h("zipkin", [get("/api/v2/services", { bodyJson: ["web"] })]))).ok).toBe(true);
    expect(await p(h("zipkin", [get("/api/v2/services", { bodyJson: { a: 1 } })]))).toMatchObject({
      ok: false,
      error: { code: "F_QUERY" },
    });
    expect(await p(h("zipkin", [get("/api/v2/services", { body: "<html>" })]))).toMatchObject({
      ok: false,
    });
  });
  it("maps failures without throwing", async () => {
    expect(
      await p(h("zipkin", [get("/api/v2/services", { status: 403, body: "n" })])),
    ).toMatchObject({ error: { code: "F_AUTH" } });
  });
});
