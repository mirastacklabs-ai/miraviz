import { describe, expect, it } from "vitest";
import { isFetchError, type FetchError, type FetchLimits, type ResolvedRange } from "@miraviz/core";
import { victorialogsConnector } from "../src/victorialogs.js";
import { CONNECTORS } from "../src/index.js";
import { connectorHarness, type Interaction } from "./harness/index.js";
import { URL_BASE, sig } from "./helpers.js";

const range: ResolvedRange = { fromMs: 1_700_000_000_000, toMs: 1_700_000_120_000, stepMs: 60_000 };
const START = "2023-11-14T22:13:20.000Z";
const END = "2023-11-14T22:15:20.000Z";

function h(interactions: Interaction[], d: Record<string, unknown> = {}, env = {}) {
  return connectorHarness({
    def: { type: "victorialogs", url: URL_BASE, ...d } as never,
    fixture: { interactions },
    env,
  });
}
const q = (
  path: string,
  query: Record<string, string>,
  response: Interaction["response"],
): Interaction => ({
  request: { method: "GET", path, query },
  response,
});
const nd = (rows: unknown[]): Interaction["response"] => ({
  status: 200,
  body: rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
});
async function run(
  x: ReturnType<typeof h>,
  expr: string,
  over: { limits?: Partial<FetchLimits>; range?: ResolvedRange | null } = {},
) {
  return victorialogsConnector.fetch({
    source: x.source,
    http: x.http,
    query: { expr },
    range: over.range === undefined ? range : over.range,
    limits: { ...x.source.limits, ...over.limits },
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
const row = (n: number) => ({
  _time: new Date(1_700_000_000_000 + n * 1000).toISOString(),
  _msg: `line ${n}`,
  _stream: '{app="a"}',
  level: "warn",
});

describe("victorialogs fetch", () => {
  it("is registered, not timeless", () => {
    expect(CONNECTORS.victorialogs).toBe(victorialogsConnector);
    expect(victorialogsConnector.timeless).toBe(false);
  });

  it("log branch: GET /select/logsql/query with RFC 3339 range and limit, parsed as ndjson-logs", async () => {
    const x = h([
      q(
        "/select/logsql/query",
        { query: "error", start: START, end: END, limit: "100001" },
        nd([row(1), row(2)]),
      ),
    ]);
    const r = await run(x, "error");
    x.fake.assertDone();
    expect(r.format).toBe("ndjson-logs");
    const d = r.dataset as {
      entries: Array<{ message: string; level?: string; labels: Record<string, string> }>;
    };
    expect(d.entries).toHaveLength(2);
    expect(d.entries[0]?.labels["app"]).toBe("a");
    expect(r.truncation.truncated).toBe(false);
  });

  it("applies the effective limit and flags truncation when the backend returns more", async () => {
    const x = h([
      q(
        "/select/logsql/query",
        { query: "error", start: START, end: END, limit: "3" },
        nd([row(1), row(2), row(3)]),
      ),
    ]);
    const r = await run(x, "error", { limits: { maxLogLines: 2 } });
    expect(r.truncation).toEqual({ truncated: true, hits: [{ limit: "maxLogLines", max: 2 }] });
    expect((r.dataset as { entries: unknown[] }).entries).toHaveLength(2);
  });

  it("stats branch: /select/logsql/stats_query_range with step, parsed as prometheus-matrix", async () => {
    const x = h([
      q(
        "/select/logsql/stats_query_range",
        { query: "* | stats by (level) count() c", start: START, end: END, step: "60s" },
        {
          status: 200,
          bodyJson: {
            status: "success",
            data: {
              resultType: "matrix",
              result: [{ metric: { level: "warn" }, values: [[1700000000, "3"]] }],
            },
          },
        },
      ),
    ]);
    const r = await run(x, "* | stats by (level) count() c");
    x.fake.assertDone();
    expect(r.format).toBe("prometheus-matrix");
  });

  it("detects stats by /\\|\\s*stats\\b/ only; `| count()` is a log query", async () => {
    const a = h([
      q(
        "/select/logsql/stats_query_range",
        { query: "x |stats count()", start: START, end: END, step: "60s" },
        {
          status: 200,
          bodyJson: { status: "success", data: { resultType: "matrix", result: [] } },
        },
      ),
    ]);
    await run(a, "x |stats count()");
    a.fake.assertDone();
    const b = h([
      q(
        "/select/logsql/query",
        { query: "x | count()", start: START, end: END, limit: "100001" },
        nd([]),
      ),
    ]);
    expect((await run(b, "x | count()")).format).toBe("ndjson-logs");
    b.fake.assertDone();
    const c = h([
      q(
        "/select/logsql/query",
        { query: "x | statsfoo", start: START, end: END, limit: "100001" },
        nd([]),
      ),
    ]);
    await run(c, "x | statsfoo");
    c.fake.assertDone();
  });

  it("sub-second steps use ms", async () => {
    const x = h([
      q(
        "/select/logsql/stats_query_range",
        { query: "* | stats count()", start: START, end: END, step: "1500ms" },
        {
          status: 200,
          bodyJson: { status: "success", data: { resultType: "matrix", result: [] } },
        },
      ),
    ]);
    await run(x, "* | stats count()", { range: { ...range, stepMs: 1500 } });
    x.fake.assertDone();
  });

  it("rejects missing/invalid range or empty expr with F_QUERY before any request", async () => {
    const x = h([]);
    expect((await fails(run(x, "e", { range: null }))).code).toBe("F_QUERY");
    expect((await fails(run(x, "e", { range: { ...range, toMs: 0 } }))).code).toBe("F_QUERY");
    expect((await fails(run(x, ""))).code).toBe("F_QUERY");
    expect(x.fake.calls).toHaveLength(0);
  });
});

describe("victorialogs errors", () => {
  const params = { query: "e", start: START, end: END, limit: "100001" };
  const cases: Array<[number, string]> = [
    [401, "F_AUTH"],
    [400, "F_QUERY"],
    [504, "F_TIMEOUT"],
    [502, "F_UNREACHABLE"],
  ];
  for (const [status, code] of cases) {
    it(`HTTP ${status} -> ${code}`, async () => {
      const x = h([q("/select/logsql/query", params, { status, body: "cannot parse query" })]);
      expect((await fails(run(x, "e"))).code).toBe(code);
    });
  }
  it("passes backend text through cut to 300", async () => {
    const x = h([
      q("/select/logsql/query", params, { status: 400, body: "bad " + "y".repeat(900) }),
    ]);
    const e = await fails(run(x, "e"));
    expect(e.message.length).toBeLessThanOrEqual(300);
    expect(e.message).toContain("bad");
  });
  it("oversized body -> F_LIMIT; malformed line -> F_QUERY; timeout -> F_TIMEOUT; refused -> F_UNREACHABLE", async () => {
    const a = h([q("/select/logsql/query", params, { status: 200, body: "x".repeat(2000) })], {
      limits: { maxResponseBytes: 100 },
    });
    expect((await fails(run(a, "e"))).code).toBe("F_LIMIT");
    const b = h([q("/select/logsql/query", params, { status: 200, body: "not json\n" })]);
    expect((await fails(run(b, "e"))).code).toBe("F_QUERY");
    const c = h([q("/select/logsql/query", params, { status: 200, body: "", delayMs: 200 })], {
      limits: { timeoutMs: 20 },
    });
    expect((await fails(run(c, "e"))).code).toBe("F_TIMEOUT");
    const d = h([q("/select/logsql/query", params, { networkError: "ECONNREFUSED" })]);
    expect((await fails(run(d, "e"))).code).toBe("F_UNREACHABLE");
  });
  it("never leaks the secret", async () => {
    const secret = "tok-SECRET-456";
    const x = h(
      [q("/select/logsql/query", params, { status: 400, body: `oops ${secret}` })],
      { auth: { type: "bearer", tokenEnv: "T" } },
      { T: secret },
    );
    const e = await fails(run(x, "e"));
    expect(e.message).not.toContain(secret);
  });
});

describe("victorialogs probe", () => {
  const probe = (x: ReturnType<typeof h>) => victorialogsConnector.probe(x.source, x.http, sig());
  const health = (response: Interaction["response"]): Interaction => ({
    request: { method: "GET", path: "/health" },
    response,
  });
  it("ok on 2xx OK", async () => {
    expect((await probe(h([health({ status: 200, body: "OK" })]))).ok).toBe(true);
  });
  it("not ok on a foreign 200 body", async () => {
    const r = await probe(h([health({ status: 200, body: "<html></html>" })]));
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe("F_QUERY");
  });
  it("not ok with mapped codes", async () => {
    expect((await probe(h([health({ status: 401 })]))).error?.code).toBe("F_AUTH");
    expect((await probe(h([health({ networkError: "ECONNREFUSED" })]))).error?.code).toBe(
      "F_UNREACHABLE",
    );
  });
});
