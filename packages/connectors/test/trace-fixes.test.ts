// TR4 review fixes (Q01-Q12): jaeger API selection, canonical order (D-78), tempo budget/404/cancel, range, blank
// bodies, partial errors, zipkin unsupported fields, id dedupe.
import { describe, expect, it } from "vitest";
import { jaegerConnector } from "../src/jaeger.js";
import { tempoConnector } from "../src/tempo.js";
import { zipkinConnector } from "../src/zipkin.js";
import { requireRange } from "../src/shared.js";
import { SID1, TID, fails, get, h, legacyTrace, otlpTrace, run } from "./trace-helpers.js";

const ID2 = "1".repeat(32);
const ID3 = "2".repeat(32);
const V3 = get("/api/v3/services", { status: 200, bodyJson: { services: ["web"] } });
const L404 = get("/api/v3/services", { status: 404, body: "404 page not found" });
const line = (o: unknown): string => `${JSON.stringify(o)}\n`;
const SEARCH = { q: "{}", start: "1700000000", end: "1700003600" };
const tsig = (limit: string) => ({ ...SEARCH, limit });
const batches = (id: string): unknown => ({
  batches: (otlpTrace(id) as { resourceSpans: unknown }).resourceSpans,
});
const hits = (...ids: string[]) => ({ traces: ids.map((traceID) => ({ traceID })) });
const tq = { traceql: "{}", limit: 2 } as const;
const bytes = (d: unknown): string =>
  JSON.stringify(d, (_k, v) => (typeof v === "bigint" ? `${v}n` : v));

describe("Q01 jaeger API selection", () => {
  it("a 200 KB services list selects v3", async () => {
    const services = Array.from({ length: 12000 }, (_, i) => `service-number-${i}`);
    const x = h("jaeger", [
      get("/api/v3/services", { status: 200, bodyJson: { services } }),
      get(`/api/v3/traces/${TID}`, { status: 200, body: line({ result: otlpTrace() }) }),
    ]);
    expect(JSON.stringify({ services }).length).toBeGreaterThan(200_000);
    const r = await run(jaegerConnector, x, { traceId: TID });
    x.fake.assertDone();
    expect(r.format).toBe("otlp-traces");
  });

  it("an HTML 200 is F_QUERY, not cached: the next call probes again", async () => {
    const x = h("jaeger", [
      get("/api/v3/services", { status: 200, body: "<html>login</html>" }),
      V3,
      get(`/api/v3/traces/${TID}`, { status: 200, body: line({ result: otlpTrace() }) }),
    ]);
    const e = await fails(run(jaegerConnector, x, { traceId: TID }));
    expect(e.code).toBe("F_QUERY");
    expect(e.message).toContain("unexpected response");
    expect((await run(jaegerConnector, x, { traceId: TID })).format).toBe("otlp-traces");
    x.fake.assertDone();
  });

  it("wrong-shaped JSON 200 is F_QUERY", async () => {
    const x = h("jaeger", [get("/api/v3/services", { status: 200, bodyJson: { data: [] } })]);
    expect((await fails(run(jaegerConnector, x, { traceId: TID }))).code).toBe("F_QUERY");
  });

  it("a 5xx is not cached", async () => {
    const x = h("jaeger", [
      get("/api/v3/services", { status: 503, body: "down" }),
      L404,
      get(`/api/traces/${TID}`, { status: 200, bodyJson: { data: [legacyTrace()] } }),
    ]);
    expect((await fails(run(jaegerConnector, x, { traceId: TID }))).code).toBe("F_UNREACHABLE");
    expect((await run(jaegerConnector, x, { traceId: TID })).format).toBe("jaeger");
    x.fake.assertDone();
  });

  it("405 selects legacy, and the choice is cached", async () => {
    const x = h("jaeger", [
      get("/api/v3/services", { status: 405, body: "no" }),
      get(`/api/traces/${TID}`, { status: 200, bodyJson: { data: [legacyTrace()] } }),
      get(`/api/traces/${TID}`, { status: 200, bodyJson: { data: [legacyTrace()] } }),
    ]);
    await run(jaegerConnector, x, { traceId: TID });
    await run(jaegerConnector, x, { traceId: TID });
    x.fake.assertDone();
  });
});

describe("Q02 shared in-flight probe", () => {
  it("parallel first fetches send one probe", async () => {
    const x = h("jaeger", [
      V3,
      get(`/api/v3/traces/${TID}`, { status: 200, body: line({ result: otlpTrace() }) }),
      get(`/api/v3/traces/${TID}`, { status: 200, body: line({ result: otlpTrace() }) }),
    ]);
    await Promise.all([
      run(jaegerConnector, x, { traceId: TID }),
      run(jaegerConnector, x, { traceId: TID }),
    ]);
    x.fake.assertDone();
    expect(x.fake.calls.filter((c) => c.url.pathname === "/api/v3/services")).toHaveLength(1);
  });
});

describe("Q03 v3 error lines", () => {
  it("an error line after result lines is F_QUERY (sanitized, <= 300)", async () => {
    const body =
      line({ result: otlpTrace() }) +
      line({ error: { message: "boom \u001b[0m " + "z".repeat(400) } });
    const x = h("jaeger", [
      V3,
      get(
        "/api/v3/traces",
        { status: 200, body },
        {
          "query.service_name": "web",
          "query.num_traces": "11",
          "query.start_time_min": "2023-11-14T22:13:20.000Z",
          "query.start_time_max": "2023-11-14T23:13:20.000Z",
        },
      ),
    ]);
    const e = await fails(run(jaegerConnector, x, { service: "web", limit: 10 }));
    expect(e.code).toBe("F_QUERY");
    expect(e.message.length).toBeLessThanOrEqual(300);
    expect(e.message).not.toContain("\u001b");
  });
});

describe("Q09 legacy partial errors", () => {
  it("keeps data and ignores errors next to it; errors with no data are fatal", async () => {
    const ok = h("jaeger", [
      L404,
      get(`/api/traces/${TID}`, {
        status: 200,
        bodyJson: { data: [legacyTrace()], errors: [{ code: 500, msg: "partial" }] },
      }),
    ]);
    expect((await run(jaegerConnector, ok, { traceId: TID })).dataset.kind).toBe("trace");
    const bad = h("jaeger", [
      L404,
      get(`/api/traces/${TID}`, { status: 200, bodyJson: { data: [], errors: [{ msg: "gone" }] } }),
    ]);
    expect((await fails(run(jaegerConnector, bad, { traceId: TID }))).code).toBe("F_QUERY");
  });
});

describe("Q06 canonical order (D-78)", () => {
  const shift = (id: string, deltaNs: number): unknown => {
    const t = otlpTrace(id) as {
      resourceSpans: { scopeSpans: { spans: Record<string, string>[] }[] }[];
    };
    for (const rs of t.resourceSpans)
      for (const ss of rs.scopeSpans)
        for (const sp of ss.spans) {
          sp["startTimeUnixNano"] = String(
            BigInt(sp["startTimeUnixNano"] as string) + BigInt(deltaNs),
          );
          sp["endTimeUnixNano"] = String(BigInt(sp["endTimeUnixNano"] as string) + BigInt(deltaNs));
        }
    return t;
  };
  const sp = { service: "web", limit: 2 };
  const v3Search = (body: string) =>
    h("jaeger", [
      V3,
      get(
        "/api/v3/traces",
        { status: 200, body },
        {
          "query.service_name": "web",
          "query.num_traces": "3",
          "query.start_time_min": "2023-11-14T22:13:20.000Z",
          "query.start_time_max": "2023-11-14T23:13:20.000Z",
        },
      ),
    ]);

  it("jaeger v3: permuted traces and spans give identical bytes, cut keeps the earliest", async () => {
    const A = shift(TID, 5_000_000);
    const B = shift(ID2, 0);
    const C = shift(ID3, 9_000_000);
    const rev = (t: unknown): unknown => {
      const c = JSON.parse(JSON.stringify(t)) as { resourceSpans: unknown[] };
      c.resourceSpans.reverse();
      return c;
    };
    const one = await run(
      jaegerConnector,
      v3Search(line({ result: A }) + line({ result: B }) + line({ result: C })),
      sp,
      { limits: { maxTracesPerSearch: 2 } },
    );
    const two = await run(
      jaegerConnector,
      v3Search(line({ result: rev(C) }) + line({ result: rev(B) }) + line({ result: rev(A) })),
      sp,
      { limits: { maxTracesPerSearch: 2 } },
    );
    expect(bytes(two.dataset)).toBe(bytes(one.dataset));
    const d = one.dataset.kind === "trace" ? one.dataset : undefined;
    expect([...new Set(d?.spans.map((s) => s.traceId))]).toEqual([ID2, TID]);
    expect(one.truncation.hits).toEqual([{ limit: "maxTracesPerSearch", max: 2 }]);
  });

  it("jaeger v3 vs VictoriaTraces legacy: multi-trace search gives identical datasets", async () => {
    const v3 = h("jaeger", [
      V3,
      get(
        "/api/v3/traces",
        { status: 200, body: line({ result: otlpTrace(ID2) }) + line({ result: otlpTrace(TID) }) },
        {
          "query.service_name": "web",
          "query.num_traces": "11",
          "query.start_time_min": "2023-11-14T22:13:20.000Z",
          "query.start_time_max": "2023-11-14T23:13:20.000Z",
        },
      ),
    ]);
    const vt = h("jaeger", [
      L404,
      get(
        "/api/traces",
        { status: 200, bodyJson: { data: [legacyTrace(TID), legacyTrace(ID2)] } },
        {
          service: "web",
          limit: "11",
          start: "1700000000000000",
          end: "1700003600000000",
        },
      ),
    ]);
    const a = await run(jaegerConnector, v3, { service: "web", limit: 10 });
    const b = await run(jaegerConnector, vt, { service: "web", limit: 10 });
    expect(bytes(b.dataset)).toBe(bytes(a.dataset));
  });

  it("zipkin: permuted traces give identical datasets", async () => {
    const z = (id: string, sid: string, ts: number) => ({
      traceId: id,
      id: sid,
      name: "op",
      timestamp: ts,
      duration: 10,
      localEndpoint: { serviceName: "web" },
    });
    const A = [z(TID, SID1, 1_700_000_000_000_000)];
    const B = [z(ID2, "00f067aa0ba902b7", 1_700_000_000_000_000)];
    const mk = (body: unknown) =>
      h("zipkin", [
        get(
          "/api/v2/traces",
          { status: 200, bodyJson: body },
          { endTs: "1700003600000", limit: "6", lookback: "3600000", serviceName: "web" },
        ),
      ]);
    const q = { serviceName: "web", limit: 5 };
    const a = await run(zipkinConnector, mk([A, B]), q);
    const b = await run(zipkinConnector, mk([B, A]), q);
    expect(bytes(b.dataset)).toBe(bytes(a.dataset));
  });

  it("tempo: permuted search hits give identical datasets", async () => {
    const mk = (order: string[]) =>
      h("tempo", [
        get("/api/search", { status: 200, bodyJson: hits(...order) }, tsig("3")),
        ...[...order]
          .sort()
          .map((id) => get(`/api/traces/${id}`, { status: 200, bodyJson: batches(id) })),
      ]);
    const a = await run(tempoConnector, mk([TID, ID2]), tq);
    const b = await run(tempoConnector, mk([ID2, TID]), tq);
    expect(bytes(b.dataset)).toBe(bytes(a.dataset));
  });
});

describe("Q07 time range bounds", () => {
  it("values beyond the Date range are F_QUERY before any request; the boundary passes", async () => {
    const x = h("tempo", []);
    const e = await fails(
      run(tempoConnector, x, tq, { range: { fromMs: 0, toMs: 8.64e15 + 1, stepMs: 1 } }),
    );
    expect(e.code).toBe("F_QUERY");
    expect(x.fake.calls).toEqual([]);
    const xj = h("jaeger", []);
    expect(
      (
        await fails(
          run(
            jaegerConnector,
            xj,
            { service: "web", limit: 10 },
            { range: { fromMs: 8.64e15, toMs: 9e15, stepMs: 1 } },
          ),
        )
      ).code,
    ).toBe("F_QUERY");
    expect(
      requireRange(x.source, "t", { fromMs: 8.64e15 - 1, toMs: 8.64e15, stepMs: 1 }).toMs,
    ).toBe(8.64e15);
  });
});

describe("Q08 blank by-id body is trace not found", () => {
  it("for jaeger (v3 and legacy), tempo and zipkin", async () => {
    const cases: [Promise<unknown>, string][] = [
      [
        run(
          jaegerConnector,
          h("jaeger", [V3, get(`/api/v3/traces/${TID}`, { status: 200, body: "  \n" })]),
          { traceId: TID },
        ),
        "jaeger v3",
      ],
      [
        run(
          jaegerConnector,
          h("jaeger", [L404, get(`/api/traces/${TID}`, { status: 200, body: "" })]),
          { traceId: TID },
        ),
        "jaeger legacy",
      ],
      [
        run(tempoConnector, h("tempo", [get(`/api/traces/${TID}`, { status: 200, body: "" })]), {
          traceId: TID,
        }),
        "tempo",
      ],
      [
        run(
          zipkinConnector,
          h("zipkin", [get(`/api/v2/trace/${TID}`, { status: 200, body: "\n" })]),
          { traceId: TID },
        ),
        "zipkin",
      ],
    ];
    for (const [p] of cases) {
      const e = await fails(p);
      expect(e.code).toBe("F_QUERY");
      expect(e.message).toContain("not found");
    }
  });
});

describe("Q04 tempo 404s and sibling cancel", () => {
  it("a per-id 404 in a search is skipped and flagged maxTracesPerSearch", async () => {
    const x = h("tempo", [
      get("/api/search", { status: 200, bodyJson: hits(TID, ID2) }, tsig("3")),
      get(`/api/traces/${TID}`, { status: 200, bodyJson: batches(TID) }),
      get(`/api/traces/${ID2}`, { status: 404, body: "trace not found" }),
    ]);
    const r = await run(tempoConnector, x, tq, { limits: { maxTracesPerSearch: 2 } });
    expect(r.truncation).toEqual({
      truncated: true,
      hits: [{ limit: "maxTracesPerSearch", max: 2 }],
    });
    expect(r.dataset.kind === "trace" && new Set(r.dataset.spans.map((s) => s.traceId))).toEqual(
      new Set([TID]),
    );
  });

  it("a fatal error in a batch aborts its siblings and is the error thrown", async () => {
    const x = h("tempo", [
      get("/api/search", { status: 200, bodyJson: hits(TID, ID2) }, tsig("3")),
      get(`/api/traces/${TID}`, { status: 400, body: "bad query" }),
      get(`/api/traces/${ID2}`, { delayMs: 5000 }),
    ]);
    const t0 = Date.now();
    const e = await fails(
      run(tempoConnector, x, tq, { limits: { maxTracesPerSearch: 2, maxConcurrency: 2 } }),
    );
    expect(e.code).toBe("F_QUERY");
    expect(e.message).toContain("bad query");
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe("Q05 tempo byte budget", () => {
  it("the remaining budget is the per-request ceiling: the over-budget body is cut off and flagged", async () => {
    const body = JSON.stringify(batches(TID));
    const x = h("tempo", [
      get("/api/search", { status: 200, bodyJson: hits(TID, ID2) }, tsig("3")),
      get(`/api/traces/${TID}`, { status: 200, body }),
      get(`/api/traces/${ID2}`, { status: 200, body: JSON.stringify(batches(ID2)) }),
    ]);
    const r = await run(tempoConnector, x, tq, {
      limits: { maxResponseBytes: body.length + 10, maxConcurrency: 1, maxTracesPerSearch: 2 },
    });
    expect(r.truncation.hits).toEqual([{ limit: "maxTracesPerSearch", max: 2 }]);
    expect(r.dataset.kind === "trace" && new Set(r.dataset.spans.map((s) => s.traceId)).size).toBe(
      1,
    );
  });

  it("a batch shares the budget, so concurrent bodies never total more than it", async () => {
    const body = JSON.stringify(batches(TID));
    const x = h("tempo", [
      get("/api/search", { status: 200, bodyJson: hits(TID, ID2) }, tsig("3")),
      get(`/api/traces/${TID}`, { status: 200, body }),
      get(`/api/traces/${ID2}`, { status: 200, body: JSON.stringify(batches(ID2)) }),
    ]);
    const r = await run(tempoConnector, x, tq, {
      limits: { maxResponseBytes: body.length + 10, maxConcurrency: 2, maxTracesPerSearch: 2 },
    });
    expect(r.truncation.truncated).toBe(true);
    expect(r.dataset.kind === "trace" && r.dataset.spans).toHaveLength(0);
  });
});

describe("Q11 / Q12", () => {
  it("zipkin rejects tags and minDuration before any request", async () => {
    const x = h("zipkin", []);
    for (const extra of [{ tags: { a: "b" } }, { minDuration: "1s" }]) {
      const e = await fails(run(zipkinConnector, x, { serviceName: "web", limit: 5, ...extra }));
      expect(e.code).toBe("F_QUERY");
      expect(e.message).toContain("do not support");
    }
    expect(x.fake.calls).toEqual([]);
  });

  it("jaeger tag values must be strings", async () => {
    const x = h("jaeger", [V3]);
    const e = await fails(
      run(jaegerConnector, x, { service: "web", limit: 5, tags: { a: 1 } as never }),
    );
    expect(e.code).toBe("F_QUERY");
  });

  it("tempo dedupes search ids case-insensitively", async () => {
    const up = TID.toUpperCase();
    const x = h("tempo", [
      get("/api/search", { status: 200, bodyJson: hits(TID, up) }, tsig("3")),
      get(`/api/traces/${TID}`, { status: 200, bodyJson: batches(TID) }),
    ]);
    await run(tempoConnector, x, tq, { limits: { maxTracesPerSearch: 2 } });
    x.fake.assertDone();
  });
});
