import { describe, expect, it } from "vitest";
import { jaegerConnector } from "../src/jaeger.js";
import { CONNECTORS } from "../src/index.js";
import { TID, fails, get, h, legacyTrace, otlpTrace, range, run } from "./trace-helpers.js";

const V3_DETECT = get("/api/v3/services", { status: 200, bodyJson: { services: ["web"] } });
const LEGACY_DETECT = get("/api/v3/services", { status: 404, body: "404 page not found" });
const hv3 = (i: Parameters<typeof h>[1], d = {}, env = {}) =>
  h("jaeger", [V3_DETECT, ...i], d, env);
const hlg = (i: Parameters<typeof h>[1], d = {}, env = {}) =>
  h("jaeger", [LEGACY_DETECT, ...i], d, env);
const START_ISO = "2023-11-14T22:13:20.000Z";
const END_ISO = "2023-11-14T23:13:20.000Z";

describe("jaeger registry", () => {
  it("is registered, not timeless", () => {
    expect(CONNECTORS.jaeger).toBe(jaegerConnector);
    expect(jaegerConnector.timeless).toBe(false);
  });
});

describe("jaeger api_v3", () => {
  it("a search with no hits (HTTP 404 No traces found) is an empty, untruncated dataset", async () => {
    const x = hv3([
      get(
        "/api/v3/traces",
        { status: 404, bodyJson: { error: { httpCode: 404, message: "No traces found" } } },
        {
          "query.service_name": "web",
          "query.num_traces": "11",
          "query.start_time_min": START_ISO,
          "query.start_time_max": END_ISO,
        },
      ),
    ]);
    const r = await run(jaegerConnector, x, { service: "web", limit: 10 });
    x.fake.assertDone();
    expect(r.dataset.kind === "trace" && r.dataset.spans).toEqual([]);
    expect(r.truncation.truncated).toBe(false);
  });

  it("a search 404 with another body ('404 page not found') throws", async () => {
    const x = hv3([
      get(
        "/api/v3/traces",
        { status: 404, body: "404 page not found" },
        {
          "query.service_name": "web",
          "query.num_traces": "11",
          "query.start_time_min": START_ISO,
          "query.start_time_max": END_ISO,
        },
      ),
    ]);
    await expect(run(jaegerConnector, x, { service: "web", limit: 10 })).rejects.toMatchObject({
      code: "F_QUERY",
    });
  });

  it("fetches a trace by id, parsing the {result} lines as otlp-traces", async () => {
    const line = JSON.stringify({ result: otlpTrace() });
    const x = hv3([get(`/api/v3/traces/${TID}`, { status: 200, body: `${line}\n` })]);
    const r = await run(jaegerConnector, x, { traceId: TID });
    x.fake.assertDone();
    expect(r.format).toBe("otlp-traces");
    expect(r.dataset.kind).toBe("trace");
    expect(r.truncation.truncated).toBe(false);
    expect(r.dataset.kind === "trace" && r.dataset.spans.map((s) => s.service)).toEqual([
      "web",
      "db",
    ]);
  });

  it("does not need a range for trace-by-id", async () => {
    const x = hv3([
      get(`/api/v3/traces/${TID}`, { status: 200, bodyJson: { result: otlpTrace() } }),
    ]);
    await run(jaegerConnector, x, { traceId: TID }, { range: null });
    x.fake.assertDone();
  });

  it("searches with RFC 3339 times, canonical attributes JSON, Go duration and limit + 1", async () => {
    const x = hv3([
      get(
        "/api/v3/traces",
        { status: 200, bodyJson: { result: otlpTrace() } },
        {
          "query.service_name": "web",
          "query.operation_name": "GET /",
          "query.attributes": '{"a":"1","b":"2"}',
          "query.duration_min": "48h",
          "query.num_traces": "11",
          "query.start_time_min": START_ISO,
          "query.start_time_max": END_ISO,
        },
      ),
    ]);
    const r = await run(
      jaegerConnector,
      x,
      {
        service: "web",
        operation: "GET /",
        tags: { b: "2", a: "1" },
        minDuration: "2d",
        limit: 10,
      },
      { limits: { maxTracesPerSearch: 10 } },
    );
    x.fake.assertDone();
    expect(r.format).toBe("otlp-traces");
  });

  it("an empty search body is an empty dataset", async () => {
    const x = hv3([
      get(
        "/api/v3/traces",
        { status: 200, body: "" },
        {
          "query.service_name": "web",
          "query.num_traces": "101",
          "query.start_time_min": START_ISO,
          "query.start_time_max": END_ISO,
        },
      ),
    ]);
    const r = await run(jaegerConnector, x, { service: "web", limit: 100 });
    expect(r.dataset.kind === "trace" && r.dataset.spans).toEqual([]);
    expect(r.truncation.truncated).toBe(false);
  });

  it("flags maxTracesPerSearch when the extra trace comes back", async () => {
    const ids = ["a".repeat(32), "b".repeat(32), "c".repeat(32)];
    const body = ids.map((id) => JSON.stringify({ result: otlpTrace(id) })).join("\n");
    const x = hv3([
      get(
        "/api/v3/traces",
        { status: 200, body },
        {
          "query.service_name": "web",
          "query.num_traces": "3",
          "query.start_time_min": START_ISO,
          "query.start_time_max": END_ISO,
        },
      ),
    ]);
    const r = await run(
      jaegerConnector,
      x,
      { service: "web", limit: 2 },
      { limits: { maxTracesPerSearch: 2 } },
    );
    expect(r.truncation).toEqual({
      truncated: true,
      hits: [{ limit: "maxTracesPerSearch", max: 2 }],
    });
    const spans = r.dataset.kind === "trace" ? r.dataset.spans : [];
    expect(new Set(spans.map((s) => s.traceId)).size).toBe(2);
  });

  it("flags maxSpansPerTrace", async () => {
    const x = hv3([
      get(`/api/v3/traces/${TID}`, { status: 200, bodyJson: { result: otlpTrace() } }),
    ]);
    const r = await run(jaegerConnector, x, { traceId: TID }, { limits: { maxSpansPerTrace: 1 } });
    expect(r.truncation).toEqual({
      truncated: true,
      hits: [{ limit: "maxSpansPerTrace", max: 1 }],
    });
  });

  it("an empty by-id body and an in-band error line are F_QUERY", async () => {
    const e1 = await fails(
      run(jaegerConnector, hv3([get(`/api/v3/traces/${TID}`, { status: 200, body: "" })]), {
        traceId: TID,
      }),
    );
    expect(e1.code).toBe("F_QUERY");
    expect(e1.message).toContain("not found");
    const e2 = await fails(
      run(
        jaegerConnector,
        hv3([
          get(`/api/v3/traces/${TID}`, {
            status: 200,
            bodyJson: { error: { code: 5, message: "trace not found" } },
          }),
        ]),
        { traceId: TID },
      ),
    );
    expect(e2.code).toBe("F_QUERY");
    expect(e2.message).toContain("trace not found");
  });
});

describe("jaeger legacy API (VictoriaTraces, Jaeger <= 2.15)", () => {
  it("falls back on a 400 from /api/v3/services (VictoriaTraces) and searches the legacy API", async () => {
    const x = h("jaeger", [
      get("/api/v3/services", {
        status: 400,
        body: 'unsupported path requested: "/api/v3/services"',
      }),
      get(
        "/api/traces",
        { status: 200, bodyJson: { data: [legacyTrace()] } },
        {
          service: "web",
          limit: "11",
          start: String(Math.round(range.fromMs) * 1000),
          end: String(Math.round(range.toMs) * 1000),
        },
      ),
    ]);
    const r = await run(jaegerConnector, x, { service: "web", limit: 10 });
    x.fake.assertDone();
    expect(r.format).toBe("jaeger");
    expect(r.dataset.kind === "trace" && r.dataset.spans.length).toBeGreaterThan(0);
  });

  it("a 400 with another body throws and is not cached (next call probes again)", async () => {
    const bad = get("/api/v3/services", { status: 400, body: "bad request: boom" });
    const x = h("jaeger", [bad, bad]);
    await expect(run(jaegerConnector, x, { service: "web", limit: 10 })).rejects.toMatchObject({
      code: "F_QUERY",
    });
    await expect(run(jaegerConnector, x, { service: "web", limit: 10 })).rejects.toMatchObject({
      code: "F_QUERY",
    });
    x.fake.assertDone();
  });

  it("falls back on a 404 from /api/v3/services and fetches by id", async () => {
    const x = hlg([
      get(`/api/traces/${TID}`, { status: 200, bodyJson: { data: [legacyTrace()] } }),
    ]);
    const r = await run(jaegerConnector, x, { traceId: TID });
    x.fake.assertDone();
    expect(r.format).toBe("jaeger");
  });

  it("detects once per source", async () => {
    const x = h("jaeger", [
      LEGACY_DETECT,
      get(`/api/traces/${TID}`, { status: 200, bodyJson: { data: [legacyTrace()] } }),
      get(`/api/traces/${TID}`, { status: 200, bodyJson: { data: [legacyTrace()] } }),
    ]);
    await run(jaegerConnector, x, { traceId: TID });
    await run(jaegerConnector, x, { traceId: TID });
    x.fake.assertDone();
  });

  it("searches with µs start/end, tags JSON, minDuration (d to h) and limit + 1", async () => {
    const x = hlg([
      get(
        "/api/traces",
        { status: 200, bodyJson: { data: [legacyTrace()] } },
        {
          service: "web",
          operation: "GET /",
          tags: '{"a":"1","b":"2"}',
          minDuration: "336h",
          limit: "6",
          start: "1700000000000000",
          end: "1700003600000000",
        },
      ),
    ]);
    const r = await run(
      jaegerConnector,
      x,
      { service: "web", operation: "GET /", tags: { b: "2", a: "1" }, minDuration: "2w", limit: 5 },
      { limits: { maxTracesPerSearch: 5 } },
    );
    x.fake.assertDone();
    expect(r.format).toBe("jaeger");
  });

  it("passes ms/s/m/h durations through", async () => {
    const x = hlg([
      get(
        "/api/traces",
        { status: 200, bodyJson: { data: [] } },
        {
          service: "web",
          minDuration: "500ms",
          limit: "101",
          start: "1700000000000000",
          end: "1700003600000000",
        },
      ),
    ]);
    await run(jaegerConnector, x, { service: "web", minDuration: "500ms", limit: 100 });
    x.fake.assertDone();
  });

  it("flags maxTracesPerSearch and maxSpansPerTrace", async () => {
    const data = ["a".repeat(32), "b".repeat(32), "c".repeat(32)].map((id) => legacyTrace(id));
    const x = hlg([
      get(
        "/api/traces",
        { status: 200, bodyJson: { data } },
        {
          service: "web",
          limit: "3",
          start: "1700000000000000",
          end: "1700003600000000",
        },
      ),
    ]);
    const r = await run(
      jaegerConnector,
      x,
      { service: "web", limit: 2 },
      { limits: { maxTracesPerSearch: 2, maxSpansPerTrace: 1 } },
    );
    expect(r.truncation.hits).toEqual([
      { limit: "maxSpansPerTrace", max: 1 },
      { limit: "maxTracesPerSearch", max: 2 },
    ]);
  });

  it("an empty trace-by-id result and a 404 are F_QUERY not found", async () => {
    const e1 = await fails(
      run(
        jaegerConnector,
        hlg([get(`/api/traces/${TID}`, { status: 200, bodyJson: { data: [] } })]),
        { traceId: TID },
      ),
    );
    expect(e1.code).toBe("F_QUERY");
    const e2 = await fails(
      run(
        jaegerConnector,
        hlg([
          get(`/api/traces/${TID}`, {
            status: 404,
            bodyJson: { data: null, errors: [{ code: 404, msg: "trace not found" }] },
          }),
        ]),
        { traceId: TID },
      ),
    );
    expect(e2.code).toBe("F_QUERY");
    expect(e2.status).toBe(404);
    expect(e2.message).toContain("trace not found");
  });

  it("a 200 body with errors is F_QUERY with the backend message", async () => {
    const x = hlg([
      get(
        "/api/traces",
        {
          status: 200,
          bodyJson: { data: null, errors: [{ code: 400, msg: "service is required" }] },
        },
        {
          service: "web",
          limit: "101",
          start: "1700000000000000",
          end: "1700003600000000",
        },
      ),
    ]);
    const e = await fails(run(jaegerConnector, x, { service: "web", limit: 100 }));
    expect(e.code).toBe("F_QUERY");
    expect(e.message).toContain("service is required");
  });
});

describe("jaeger errors", () => {
  const search = { service: "web", limit: 10 } as const;
  it.each([
    [401, "F_AUTH"],
    [403, "F_AUTH"],
    [500, "F_QUERY"],
    [502, "F_UNREACHABLE"],
    [503, "F_UNREACHABLE"],
    [504, "F_TIMEOUT"],
  ])("detection HTTP %i is %s", async (status, code) => {
    const x = h("jaeger", [get("/api/v3/services", { status, body: "nope" })]);
    const e = await fails(run(jaegerConnector, x, search));
    expect(e.code).toBe(code);
  });

  it("maps network errors to F_UNREACHABLE and timeouts to F_TIMEOUT", async () => {
    const e1 = await fails(
      run(
        jaegerConnector,
        h("jaeger", [get("/api/v3/services", { networkError: "ECONNREFUSED" })]),
        search,
      ),
    );
    expect(e1.code).toBe("F_UNREACHABLE");
    const e2 = await fails(
      run(
        jaegerConnector,
        h("jaeger", [get("/api/v3/services", { delayMs: 500 })], { limits: { timeoutMs: 50 } }),
        search,
      ),
    );
    expect(e2.code).toBe("F_TIMEOUT");
  });

  it("a search error is F_QUERY with the backend message cut to 300 and sanitized", async () => {
    const msg = "bad\u001b[31m query " + "x".repeat(400);
    const x = hlg([
      get(
        "/api/traces",
        { status: 400, body: msg },
        {
          service: "web",
          limit: "11",
          start: "1700000000000000",
          end: "1700003600000000",
        },
      ),
    ]);
    const e = await fails(run(jaegerConnector, x, search));
    expect(e.code).toBe("F_QUERY");
    expect(e.message.length).toBeLessThanOrEqual(300);
    expect(e.message).not.toContain("\u001b");
    expect(e.message).toContain("bad");
  });

  it("an oversized body is F_LIMIT", async () => {
    const x = hlg([get(`/api/traces/${TID}`, { status: 200, body: "x".repeat(2000) })], {
      limits: { maxResponseBytes: 1000 },
    });
    expect((await fails(run(jaegerConnector, x, { traceId: TID }))).code).toBe("F_LIMIT");
  });

  it("never puts the secret in an error", async () => {
    const x = h(
      "jaeger",
      [get("/api/v3/services", { status: 500, body: "token tok-SECRET-123 rejected" })],
      { auth: { type: "bearer", tokenEnv: "T" } },
      { T: "tok-SECRET-123" },
    );
    const e = await fails(run(jaegerConnector, x, search));
    expect(e.message).not.toContain("tok-SECRET-123");
    expect(e.message).toContain("***");
    expect(x.fake.calls[0]?.headers["authorization"]).toBe("Bearer tok-SECRET-123");
  });

  it("validates before any request: bad id, empty service, missing or invalid range", async () => {
    const x = h("jaeger", []);
    expect((await fails(run(jaegerConnector, x, { traceId: "xyz" }))).code).toBe("F_QUERY");
    expect((await fails(run(jaegerConnector, x, { service: "", limit: 1 }))).code).toBe("F_QUERY");
    expect((await fails(run(jaegerConnector, x, search, { range: null }))).code).toBe("F_QUERY");
    expect(
      (await fails(run(jaegerConnector, x, search, { range: { ...range, toMs: range.fromMs } })))
        .code,
    ).toBe("F_QUERY");
    expect(x.fake.calls).toEqual([]);
  });
});

describe("jaeger probe", () => {
  it("falls back to legacy on a VictoriaTraces 400, fails on any other 400", async () => {
    const vt = h("jaeger", [
      get("/api/v3/services", {
        status: 400,
        body: 'unsupported path requested: "/api/v3/services"',
      }),
      get("/api/services", { status: 200, bodyJson: { data: ["a"], total: 1 } }),
    ]);
    expect((await jaegerConnector.probe(vt.source, vt.http, new AbortController().signal)).ok).toBe(
      true,
    );
    const bad = h("jaeger", [get("/api/v3/services", { status: 400, body: "bad request" })]);
    expect(
      (await jaegerConnector.probe(bad.source, bad.http, new AbortController().signal)).ok,
    ).toBe(false);
  });
  it("is ok on a v3 services document", async () => {
    const x = h("jaeger", [V3_DETECT]);
    expect((await jaegerConnector.probe(x.source, x.http, new AbortController().signal)).ok).toBe(
      true,
    );
    x.fake.assertDone();
  });
  it("falls back to /api/services on a 404", async () => {
    const x = h("jaeger", [
      LEGACY_DETECT,
      get("/api/services", { status: 200, bodyJson: { data: ["a"], total: 1 } }),
    ]);
    expect((await jaegerConnector.probe(x.source, x.http, new AbortController().signal)).ok).toBe(
      true,
    );
    x.fake.assertDone();
  });
  it("is not ok on a 2xx that is not a services document (strict)", async () => {
    const x = h("jaeger", [
      get("/api/v3/services", { status: 200, body: "<html>" }),
      get("/api/services", { status: 200, bodyJson: { hello: 1 } }),
    ]);
    const r = await jaegerConnector.probe(x.source, x.http, new AbortController().signal);
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe("F_QUERY");
  });
  it("maps auth failure and never throws", async () => {
    const x = h("jaeger", [get("/api/v3/services", { status: 401, body: "no" })]);
    const r = await jaegerConnector.probe(x.source, x.http, new AbortController().signal);
    expect(r).toMatchObject({ ok: false, error: { code: "F_AUTH" } });
  });
});

describe("M5 at unit level: same trace via Jaeger api_v3 and VictoriaTraces (legacy)", () => {
  it("normalizes to identical datasets", async () => {
    const v3 = hv3([
      get(`/api/v3/traces/${TID}`, {
        status: 200,
        body: `${JSON.stringify({ result: otlpTrace() })}\n`,
      }),
    ]);
    const vt = hlg([
      get(`/api/traces/${TID}`, { status: 200, bodyJson: { data: [legacyTrace()] } }),
    ]);
    const a = await run(jaegerConnector, v3, { traceId: TID });
    const b = await run(jaegerConnector, vt, { traceId: TID });
    expect(a.format).not.toBe(b.format);
    expect(b.dataset).toEqual(a.dataset);
  });
});
