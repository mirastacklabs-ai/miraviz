import { describe, expect, it } from "vitest";
import { autoStep, isFetchError, type FetchError, type ResolvedRange } from "@miraviz/core";
import { prometheusConnector, formatSeconds } from "../src/prometheus.js";
import { CONNECTORS } from "../src/index.js";
import { connectorHarness, loadFixture, type Interaction } from "./harness/index.js";
import { URL_BASE, sig } from "./helpers.js";

const def = { type: "prometheus", url: URL_BASE } as const;
const range: ResolvedRange = { fromMs: 1_700_000_000_000, toMs: 1_700_000_120_000, stepMs: 60_000 };

function h(interactions: Interaction[], d: Record<string, unknown> = {}, env = {}) {
  return connectorHarness({ def: { ...def, ...d } as never, fixture: { interactions }, env });
}
const post = (form: Record<string, string>, response: Interaction["response"]): Interaction => ({
  request: { method: "POST", path: "/api/v1/query_range", bodyForm: form },
  response,
});
const form = (over: Record<string, string> = {}): Record<string, string> => ({
  query: "up",
  start: "1700000000",
  end: "1700000120",
  step: "60",
  ...over,
});
const ok = (result: unknown[]): Interaction["response"] => ({
  status: 200,
  bodyJson: { status: "success", data: { resultType: "matrix", result } },
});

async function run(
  x: ReturnType<typeof h>,
  r: ResolvedRange = range,
  limits = x.source.limits,
  expr = "up",
) {
  return prometheusConnector.fetch({
    source: x.source,
    http: x.http,
    query: { expr },
    range: r,
    limits,
    signal: sig(),
  });
}
async function fails(p: Promise<unknown>): Promise<FetchError> {
  try {
    await p;
  } catch (e) {
    if (isFetchError(e)) return e;
    throw e;
  }
  throw new Error("expected FetchError");
}

describe("registration", () => {
  it("is registered as prometheus, not timeless", () => {
    expect(CONNECTORS.prometheus).toBe(prometheusConnector);
    expect(prometheusConnector.type).toBe("prometheus");
    expect(prometheusConnector.timeless).toBe(false);
  });
});

describe("fetch", () => {
  it("replays a recorded query_range and returns a prometheus-matrix dataset", async () => {
    const x = connectorHarness({
      def: def as never,
      fixture: loadFixture("prometheus-range"),
    });
    const r = await prometheusConnector.fetch({
      source: x.source,
      http: x.http,
      query: { expr: "rate(http_requests_total[5m])" },
      range,
      limits: x.source.limits,
      signal: sig(),
    });
    x.fake.assertDone();
    expect(r.format).toBe("prometheus-matrix");
    expect(r.truncation).toBe(r.dataset.truncation);
    expect(r.truncation.truncated).toBe(false);
    const d = r.dataset as { kind: string; series: Array<{ labels: unknown; points: unknown[] }> };
    expect(d.kind).toBe("metric");
    expect(d.series).toHaveLength(2);
    expect(d.series[1]?.points[1]).toEqual([1_700_000_060_000, null]);
    expect(x.fake.calls[0]?.method).toBe("POST");
    expect(x.fake.calls[0]?.headers["content-type"]).toContain("application/x-www-form-urlencoded");
  });

  it("injects range: seconds with up to 3 decimals, step in seconds", async () => {
    const x = h([
      post(form({ start: "1700000000.123", end: "1700000120.5", step: "0.5" }), ok([])),
    ]);
    await run(x, { fromMs: 1_700_000_000_123, toMs: 1_700_000_120_500, stepMs: 500 });
    x.fake.assertDone();
  });

  it("formatSeconds uses integer math, trims zeros", () => {
    expect(formatSeconds(0)).toBe("0");
    expect(formatSeconds(1000)).toBe("1");
    expect(formatSeconds(1500)).toBe("1.5");
    expect(formatSeconds(1001)).toBe("1.001");
    expect(formatSeconds(1_700_000_000_050)).toBe("1700000000.05");
  });

  it("sends the step it is given (pinned) and the autoStep value when defaulted", async () => {
    const pinned = h([post(form({ step: "15" }), ok([]))]);
    await run(pinned, { ...range, stepMs: 15_000 });
    pinned.fake.assertDone();

    // default: range 6h -> 21600s/1000 = 21.6s -> nice 30s
    const six = 6 * 3_600_000;
    const auto = autoStep(six, 1000);
    expect(auto).toBe(30_000);
    const x = h([post(form({ end: "1700021600", step: "30" }), ok([]))]);
    await run(x, { fromMs: range.fromMs, toMs: range.fromMs + six, stepMs: auto });
    x.fake.assertDone();
  });

  it("fails F_LIMIT before sending when the range exceeds 11000 points", async () => {
    const x = h([]);
    const e = await fails(run(x, { fromMs: 0, toMs: 11_001_000, stepMs: 1000 }));
    expect(e.code).toBe("F_LIMIT");
    expect(x.fake.calls).toHaveLength(0);
    // exactly 11000 points is sent
    const y = h([post(form({ start: "0", end: "10999", step: "1" }), ok([]))]);
    await run(y, { fromMs: 0, toMs: 10_999_000, stepMs: 1000 });
    y.fake.assertDone();
  });

  it("rejects a missing range or non-positive step with F_QUERY", async () => {
    const x = h([]);
    const e = await fails(
      prometheusConnector.fetch({
        source: x.source,
        http: x.http,
        query: { expr: "up" },
        range: null,
        limits: x.source.limits,
        signal: sig(),
      }),
    );
    expect(e.code).toBe("F_QUERY");
    expect((await fails(run(x, { ...range, stepMs: 0 }))).code).toBe("F_QUERY");
  });

  it("truncates and flags series over maxSeries", async () => {
    const mk = (n: number) => ({ metric: { i: String(n) }, values: [[1700000000, "1"]] });
    const x = h([post(form(), ok([mk(1), mk(2), mk(3)]))]);
    const r = await run(x, range, { ...x.source.limits, maxSeries: 2 });
    expect((r.dataset as { series: unknown[] }).series).toHaveLength(2);
    expect(r.truncation).toEqual({ truncated: true, hits: [{ limit: "maxSeries", max: 2 }] });
  });

  it("truncates and flags points over maxPointsPerSeries (keeps latest)", async () => {
    const vals = [1, 2, 3, 4].map((i) => [1700000000 + i, String(i)]);
    const x = h([post(form(), ok([{ metric: { a: "b" }, values: vals }]))]);
    const r = await run(x, range, { ...x.source.limits, maxPointsPerSeries: 2 });
    const s = (r.dataset as { series: Array<{ points: Array<[number, number]> }> }).series[0];
    expect(s?.points.map((p) => p[1])).toEqual([3, 4]);
    expect(r.truncation).toEqual({
      truncated: true,
      hits: [{ limit: "maxPointsPerSeries", max: 2 }],
    });
  });

  it("applies metricTypeOverride", async () => {
    const x = h([post(form(), ok([{ metric: { __name__: "foo" }, values: [[1700000000, "1"]] }]))]);
    const r = await prometheusConnector.fetch({
      source: x.source,
      http: x.http,
      query: { expr: "up" },
      range,
      limits: x.source.limits,
      metricTypeOverride: "counter",
      signal: sig(),
    });
    expect((r.dataset as { meta: { type: string } }).meta.type).toBe("counter");
  });

  it("sends static headers (tenant) and auth for any flavor, no flavor-specific behavior", async () => {
    for (const flavor of ["prometheus", "victoriametrics", "thanos", "mimir", "cortex"]) {
      const x = connectorHarness({
        def: {
          ...def,
          flavor,
          headers: { "X-Scope-OrgID": "tenant1" },
          auth: { type: "bearer", tokenEnv: "T" },
        } as never,
        env: { T: "fake-token-123" },
        fixture: { interactions: [post(form(), ok([]))] },
      });
      await run(x);
      x.fake.assertDone();
      expect(x.fake.calls[0]?.headers["x-scope-orgid"]).toBe("tenant1");
      expect(x.fake.calls[0]?.headers["authorization"]).toBe("Bearer fake-token-123");
    }
  });
});

describe("error mapping", () => {
  const cases: Array<[string, Interaction["response"], string]> = [
    ["401", { status: 401, body: "nope" }, "F_AUTH"],
    ["403", { status: 403, body: "nope" }, "F_AUTH"],
    ["504", { status: 504 }, "F_TIMEOUT"],
    ["503", { status: 503 }, "F_UNREACHABLE"],
    ["302", { status: 302, headers: { location: "https://evil.test/" } }, "F_UNREACHABLE"],
    ["refused", { networkError: "ECONNREFUSED" }, "F_UNREACHABLE"],
    ["404", { status: 404, body: "not found" }, "F_QUERY"],
  ];
  it.each(cases)("%s -> %s", async (_n, response, code) => {
    const x = h([post(form(), response)]);
    expect((await fails(run(x))).code).toBe(code);
  });

  it("maps a slow backend to F_TIMEOUT", async () => {
    const x = h([post(form(), { delayMs: 500, ...ok([]) })], { limits: { timeoutMs: 20 } });
    expect((await fails(run(x))).code).toBe("F_TIMEOUT");
  });

  it("passes the backend error message through, cut to 300, as F_QUERY", async () => {
    const msg = "parse error: " + "x".repeat(600);
    const x = h([
      post(form(), {
        status: 400,
        bodyJson: { status: "error", errorType: "bad_data", error: msg },
      }),
    ]);
    const e = await fails(run(x));
    expect(e.code).toBe("F_QUERY");
    expect(e.status).toBe(400);
    expect(e.message).toContain("parse error: xxx");
    expect(e.message.length).toBeLessThanOrEqual(300);
  });

  it("maps a 200 body with status:error to F_QUERY", async () => {
    const x = h([
      post(form(), { status: 200, bodyJson: { status: "error", error: "bad things" } }),
    ]);
    const e = await fails(run(x));
    expect(e.code).toBe("F_QUERY");
    expect(e.message).toContain("bad things");
  });

  it("maps the backend resolution refusal to F_LIMIT", async () => {
    const x = h([
      post(form(), {
        status: 422,
        bodyJson: {
          status: "error",
          error: "exceeded maximum resolution of 11,000 points per timeseries",
        },
      }),
    ]);
    expect((await fails(run(x))).code).toBe("F_LIMIT");
  });

  it("maps an oversized body to F_LIMIT", async () => {
    const x = h([post(form(), ok([]))], { limits: { maxResponseBytes: 10 } });
    expect((await fails(run(x))).code).toBe("F_LIMIT");
  });

  it("maps an unparsable body to F_QUERY", async () => {
    const x = h([post(form(), { status: 200, body: "<html>not json</html>" })]);
    const e = await fails(run(x));
    expect(e.code).toBe("F_QUERY");
  });

  it("maps a non-matrix result to F_QUERY", async () => {
    const x = h([
      post(form(), {
        status: 200,
        bodyJson: { status: "success", data: { resultType: "vector", result: [] } },
      }),
    ]);
    expect((await fails(run(x))).code).toBe("F_QUERY");
  });

  it("never leaks secret values in errors (message and JSON)", async () => {
    const secret = "s3cr3t-token-xyz";
    const x = connectorHarness({
      def: { ...def, auth: { type: "bearer", tokenEnv: "T" } } as never,
      env: { T: secret },
      fixture: {
        interactions: [
          post(form(), {
            status: 400,
            bodyJson: { status: "error", error: `bad token ${secret}` },
          }),
        ],
      },
    });
    const e = await fails(run(x));
    expect(JSON.stringify({ m: e.message, c: e.code })).not.toContain(secret);
    expect(e.message).toContain("***");
    expect(JSON.stringify(x.source)).not.toContain(secret);
  });
});

describe("probe (sources test)", () => {
  const get = (response: Interaction["response"]): Interaction => ({
    request: { method: "GET", path: "/api/v1/status/buildinfo" },
    response,
  });

  it("ok via buildinfo", async () => {
    const x = h([
      get({ status: 200, bodyJson: { status: "success", data: { version: "2.50.0" } } }),
    ]);
    const r = await prometheusConnector.probe(x.source, x.http, sig());
    x.fake.assertDone();
    expect(r).toMatchObject({ name: "src", type: "prometheus", ok: true });
    expect(r.error).toBeUndefined();
    expect(typeof r.latencyMs).toBe("number");
  });

  it("honours a url path prefix", async () => {
    const x = connectorHarness({
      def: { ...def, url: `${URL_BASE}/prometheus` } as never,
      fixture: {
        interactions: [
          {
            request: { method: "GET", path: "/prometheus/api/v1/status/buildinfo" },
            response: { status: 200, bodyJson: { status: "success", data: {} } },
          },
        ],
      },
    });
    expect((await prometheusConnector.probe(x.source, x.http, sig())).ok).toBe(true);
    x.fake.assertDone();
  });

  it.each([
    [{ status: 401 }, "F_AUTH"],
    [{ status: 404, body: "no" }, "F_QUERY"],
    [{ networkError: "ECONNREFUSED" }, "F_UNREACHABLE"],
  ] as Array<[Interaction["response"], string]>)("never throws: %j -> %s", async (resp, code) => {
    const x = h([get(resp)]);
    const r = await prometheusConnector.probe(x.source, x.http, sig());
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe(code);
  });

  it.each([
    ["HTML", "<html><body>login</body></html>"],
    ["JSON without success", '{"status":"error"}'],
    ["empty object", "{}"],
  ])("a 200 %s body is not ok (not a Prometheus API)", async (_n, body) => {
    const x = h([get({ status: 200, body })]);
    const r = await prometheusConnector.probe(x.source, x.http, sig());
    expect(r.ok).toBe(false);
    expect(r.error?.message).toContain("not a Prometheus-compatible API");
  });

  it("a 200 body over 64 KiB is not ok", async () => {
    const big = JSON.stringify({ status: "success", pad: "x".repeat(70_000) });
    const x = h([get({ status: 200, body: big })]);
    expect((await prometheusConnector.probe(x.source, x.http, sig())).ok).toBe(false);
  });

  it("scrubs secrets from probe errors", async () => {
    const secret = "probe-secret-abc";
    const x = connectorHarness({
      def: { ...def, auth: { type: "bearer", tokenEnv: "T" } } as never,
      env: { T: secret },
      fixture: { interactions: [get({ status: 400, body: `bad ${secret}` })] },
    });
    const r = await prometheusConnector.probe(x.source, x.http, sig());
    expect(JSON.stringify(r)).not.toContain(secret);
  });

  it("works through the runtime", async () => {
    const x = h([get({ status: 200, bodyJson: { status: "success", data: {} } })]);
    const rt = x.runtime({ prometheus: prometheusConnector });
    expect((await rt.probe("src", sig())).ok).toBe(true);
  });
});

describe("range / expr validation (D-45)", () => {
  it.each([
    ["1999.6 ms rounds to 2", 1999.6, "2"],
    ["1999.4 ms", 1999.4, "1.999"],
    ["0 ms", 0, "0"],
  ])("formatSeconds %s", (_n, ms, out) => {
    expect(formatSeconds(ms)).toBe(out);
  });

  it.each([
    ["step 0.4 ms", { fromMs: 1000, toMs: 5000, stepMs: 0.4 }],
    ["negative from", { fromMs: -1, toMs: 5000, stepMs: 1000 }],
    ["negative to", { fromMs: 0, toMs: -5, stepMs: 1000 }],
    ["NaN from", { fromMs: NaN, toMs: 5000, stepMs: 1000 }],
    ["Infinity to", { fromMs: 0, toMs: Infinity, stepMs: 1000 }],
    ["Infinity step", { fromMs: 0, toMs: 5000, stepMs: Infinity }],
    ["to <= from", { fromMs: 5000, toMs: 5000, stepMs: 1000 }],
  ])("%s -> F_QUERY, no request", async (_n, r) => {
    const x = h([]);
    const e = await fails(run(x, r as ResolvedRange));
    expect(e.code).toBe("F_QUERY");
    x.fake.assertDone();
  });

  it.each([
    ["empty", ""],
    ["null", null],
    ["number", 5],
  ])("expr %s -> F_QUERY, no request", async (_n, expr) => {
    const x = h([]);
    const e = await fails(run(x, range, x.source.limits, expr as never));
    expect(e.code).toBe("F_QUERY");
    x.fake.assertDone();
  });
});
