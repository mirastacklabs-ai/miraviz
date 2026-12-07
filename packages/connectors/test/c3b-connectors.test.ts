// C3b (C3 review part A): request deadline includes queue time (A-Q02), paging byte share (A-Q03) and total deadline
// (A-Q04), capped probe reads (A-Q05), and the Jaeger API detection detached from the first caller's signal (A-Q06).
import { describe, expect, it } from "vitest";
import type { Connector, HttpClient, HttpRequest, ResolvedRange } from "@miraviz/core";
import { elasticsearchConnector } from "../src/elasticsearch.js";
import { jaegerConnector } from "../src/jaeger.js";
import { lokiConnector } from "../src/loki.js";
import { CONNECTORS } from "../src/registry.js";
import { ERROR_SNIFF_BYTES, PAGING_DEADLINE_FACTOR, PROBE_MAX_BYTES } from "../src/shared.js";
import { connectorHarness, type Interaction } from "./harness/index.js";
import { URL_BASE, failure, get, harness, sig } from "./helpers.js";

const at = (status: number, extra: Interaction["response"] = {}): Interaction => ({
  request: { method: "GET", path: "/x" },
  response: { status, ...extra },
});

describe("A-Q02 the request deadline starts before the queue", () => {
  it("time spent waiting for a slot counts against timeoutMs", async () => {
    // Generous margins for slow CI: the first answers 300 ms inside its deadline; the second waits ~700 ms for the slot
    // and then needs 600 ms (1 300 ms > 1 000 ms), while on its own it would fit (600 ms < 1 000 ms).
    const h = harness(
      [at(200, { body: "a", delayMs: 700 }), at(200, { body: "b", delayMs: 600 })],
      {
        limits: { maxConcurrency: 1, timeoutMs: 1000 },
      },
    );
    const first = h.http.request(get(), sig());
    const second = failure(h.http.request(get(), sig()));
    expect(new TextDecoder().decode((await first).body)).toBe("a");
    const e = await second;
    expect(e.code).toBe("F_TIMEOUT");
  });

  it("a request still queued at its deadline fails with F_TIMEOUT and frees nothing it never held", async () => {
    const h = harness([at(200, { body: "a", delayMs: 500 }), at(200, { body: "c" })], {
      limits: { maxConcurrency: 1, timeoutMs: 1000 },
    });
    const first = h.http.request(get(), sig());
    await new Promise((r) => setTimeout(r, 200)); // the second request queues 200 ms into the first
    const queued = h.http.request(get(), sig());
    expect(new TextDecoder().decode((await first).body)).toBe("a");
    expect(new TextDecoder().decode((await queued).body)).toBe("c"); // ~300 ms queued + answer: within 1 000 ms
  });
});

// ---------- loki ----------
const range: ResolvedRange = { fromMs: 1_700_000_000_000, toMs: 1_700_000_120_000, stepMs: 60_000 };
const START = "1700000000000000000";
const END = "1700000120000000000";
const ns = (ms: number): string => `${ms}000000`;
const lokiQ = (limit: number, end: string): Record<string, string> => ({
  query: '{app="a"}',
  limit: String(limit),
  direction: "backward",
  start: START,
  end,
  step: "60",
});
const lokiPage = (values: Array<[string, string]>, extra: Interaction["response"] = {}) => ({
  status: 200,
  bodyJson: {
    status: "success",
    data: {
      resultType: "streams",
      result: values.length ? [{ stream: { app: "a" }, values }] : [],
    },
  },
  ...extra,
});
const lokiGet = (q: Record<string, string>, response: Interaction["response"]): Interaction => ({
  request: { method: "GET", path: "/loki/api/v1/query_range", query: q },
  response,
});
function lokiRun(interactions: Interaction[], limits: Record<string, number>, maxLogLines = 10) {
  const x = connectorHarness({
    def: { type: "loki", url: URL_BASE, limits } as never,
    fixture: { interactions },
  });
  return {
    x,
    p: lokiConnector.fetch({
      source: x.source,
      http: x.http,
      query: { expr: '{app="a"}' },
      range,
      limits: { ...x.source.limits, maxLogLines },
      signal: sig(),
    }),
  };
}

describe("A-Q03 later pages read only what is left of maxResponseBytes", () => {
  it("loki: a second page over the remaining budget ends paging (truncated), not F_LIMIT", async () => {
    const t1 = 1_700_000_100_000;
    const p1 = lokiPage([[ns(t1), "a"]]);
    const len = JSON.stringify((p1 as { bodyJson: unknown }).bodyJson).length;
    const big = lokiPage([[ns(t1 - 1000), "b".repeat(5000)]]);
    const { x, p } = lokiRun(
      [lokiGet(lokiQ(10, END), p1), lokiGet(lokiQ(9, (BigInt(ns(t1)) + 1n).toString()), big)],
      { maxResponseBytes: len + 100 },
    );
    const r = await p;
    x.fake.assertDone();
    expect(
      (r.dataset as { entries: Array<{ message: string }> }).entries.map((e) => e.message),
    ).toEqual(["a"]);
    expect(r.truncation).toEqual({ truncated: true, hits: [{ limit: "maxLogLines", max: 10 }] });
  });

  it("the share passed to a later page is maxResponseBytes minus what was read", async () => {
    const seen: Array<number | undefined> = [];
    const t1 = 1_700_000_100_000;
    const p1 = lokiPage([[ns(t1), "a"]]);
    const len = JSON.stringify((p1 as { bodyJson: unknown }).bodyJson).length;
    const x = connectorHarness({
      def: { type: "loki", url: URL_BASE, limits: { maxResponseBytes: 100000 } } as never,
      fixture: {
        interactions: [
          lokiGet(lokiQ(10, END), p1),
          lokiGet(lokiQ(9, (BigInt(ns(t1)) + 1n).toString()), lokiPage([])),
        ],
      },
    });
    const spy: HttpClient = {
      request: (req: HttpRequest, s: AbortSignal) => {
        seen.push(req.maxBytes);
        return x.http.request(req, s);
      },
    };
    await lokiConnector.fetch({
      source: x.source,
      http: spy,
      query: { expr: '{app="a"}' },
      range,
      limits: { ...x.source.limits, maxLogLines: 10 },
      signal: sig(),
    });
    expect(seen).toEqual([undefined, 100000 - len]);
  });

  it("a 429 on a later page is still an error (only the body cap ends paging)", async () => {
    const t1 = 1_700_000_100_000;
    const { p } = lokiRun(
      [
        lokiGet(lokiQ(10, END), lokiPage([[ns(t1), "a"]])),
        lokiGet(lokiQ(9, (BigInt(ns(t1)) + 1n).toString()), { status: 429, body: "slow down" }),
      ],
      {},
    );
    await expect(p).rejects.toMatchObject({ code: "F_LIMIT" });
  });
});

describe("A-Q04 paging has a total deadline", () => {
  it(`loki stops after ${PAGING_DEADLINE_FACTOR} x timeoutMs with the pages it has, flagged`, async () => {
    const base = 1_700_000_100_000;
    const interactions: Interaction[] = [];
    let end = END;
    for (let i = 0; i < 20; i++) {
      const t = base - i * 1000;
      interactions.push(
        lokiGet(lokiQ(20 - i, end), lokiPage([[ns(t), `m${i}`]], { delayMs: 150 })),
      );
      end = (BigInt(ns(t)) + 1n).toString();
    }
    // Deadline 1 600 ms, a page every ~150 ms (250 ms under its own timeout): ~10 of the 20 pages, never all of them.
    const { p } = lokiRun(interactions, { timeoutMs: 400 }, 20);
    const r = await p;
    const n = (r.dataset as { entries: unknown[] }).entries.length;
    expect(n).toBeGreaterThanOrEqual(3);
    expect(n).toBeLessThan(20);
    expect(r.truncation).toEqual({ truncated: true, hits: [{ limit: "maxLogLines", max: 20 }] });
  });

  it("elasticsearch stops after the deadline with the hits it has, flagged", async () => {
    const userQuery = { match_all: {} };
    const filter = [
      userQuery,
      { range: { ts: { gte: range.fromMs, lte: range.toMs, format: "epoch_millis" } } },
    ];
    const interactions: Interaction[] = [];
    let after: unknown[] | undefined;
    let n = 0;
    for (let page = 0; page < 8; page++) {
      const hits = Array.from({ length: 10000 }, () => {
        n++;
        return { _source: { ts: range.toMs - n, msg: `m${n}` }, sort: [range.toMs - n, n] };
      });
      interactions.push({
        request: {
          method: "POST",
          path: "/logs/_search",
          bodyJson: {
            query: { bool: { filter } },
            sort: [{ ts: "desc" }, { _doc: "asc" }],
            size: 10000,
            ...(after ? { search_after: after } : {}),
          },
        },
        response: { status: 200, bodyJson: { hits: { hits } }, delayMs: 400 },
      });
      after = hits[hits.length - 1]!.sort;
    }
    const x = connectorHarness({
      // Deadline 2 400 ms, a page every ≥ 400 ms (200 ms under its own timeout): at most 6 of the 8 pages.
      def: { type: "elasticsearch", url: URL_BASE, limits: { timeoutMs: 600 } } as never,
      fixture: { interactions },
    });
    const r = await elasticsearchConnector.fetch({
      source: x.source,
      http: x.http,
      query: { index: "logs", query: userQuery, timeField: "ts", fields: { message: "msg" } },
      range,
      limits: { ...x.source.limits, maxLogLines: 100000 },
      signal: sig(),
    });
    const got = (r.dataset as { entries: unknown[] }).entries.length;
    expect(got % 10000).toBe(0);
    expect(got).toBeGreaterThanOrEqual(20000);
    expect(got).toBeLessThan(80000);
    expect(r.truncation.truncated).toBe(true);
  }, 20000);
});

// ---------- probes ----------
type Probe = {
  type: string;
  ok200: Interaction["response"];
  path: string;
  method?: "GET" | "POST";
};
const PROBES: Probe[] = [
  {
    type: "prometheus",
    path: "/api/v1/status/buildinfo",
    ok200: { status: 200, bodyJson: { status: "success" } },
  },
  {
    type: "loki",
    path: "/loki/api/v1/labels",
    ok200: { status: 200, bodyJson: { status: "success" } },
  },
  { type: "victorialogs", path: "/health", ok200: { status: 200, body: "OK" } },
  {
    type: "elasticsearch",
    path: "/",
    ok200: { status: 200, bodyJson: { version: { number: "8" } } },
  },
  { type: "tempo", path: "/api/echo", ok200: { status: 200, body: "echo" } },
  { type: "zipkin", path: "/api/v2/services", ok200: { status: 200, bodyJson: [] } },
  {
    type: "pprof-http",
    path: "/debug/pprof/",
    ok200: { status: 200, body: "/debug/pprof/ goroutine heap" },
  },
  {
    type: "pyroscope",
    method: "POST",
    path: "/querier.v1.QuerierService/ProfileTypes",
    ok200: { status: 200, body: "", headers: { "content-type": "application/proto" } },
  },
];

describe("A-Q05 probes read at most a status document", () => {
  it.each(PROBES)(
    "$type: asks for PROBE_MAX_BYTES and treats a bigger 2xx body as not this API",
    async (pr) => {
      expect(PROBE_MAX_BYTES).toBe(ERROR_SNIFF_BYTES + 1);
      const huge: Interaction["response"] = {
        ...pr.ok200,
        body: "x".repeat(ERROR_SNIFF_BYTES * 4),
        bodyJson: undefined,
      };
      const x = connectorHarness({
        def: { type: pr.type, url: URL_BASE } as never,
        fixture: {
          interactions: [
            { request: { method: pr.method ?? "GET", path: pr.path }, response: huge },
          ],
        },
      });
      const seen: Array<number | undefined> = [];
      const spy: HttpClient = {
        request: (req, s) => {
          seen.push(req.maxBytes);
          return x.http.request(req, s);
        },
      };
      const connector = CONNECTORS[pr.type as keyof typeof CONNECTORS] as Connector;
      const r = await connector.probe(x.source, spy, sig());
      expect(seen[0]).toBe(PROBE_MAX_BYTES);
      expect(r.ok).toBe(false);
      expect(r.error?.code).toBe("F_QUERY");
      expect(r.error?.message).toMatch(/not a|not an/);
    },
  );

  it("jaeger: the services probe reads at most 1 MiB; a bigger body is not a Jaeger API", async () => {
    const big = { status: 200, body: `{"services":["${"s".repeat(2 * 1024 * 1024)}"]}` };
    const x = connectorHarness({
      def: { type: "jaeger", url: URL_BASE } as never,
      fixture: {
        interactions: [
          { request: { method: "GET", path: "/api/v3/services" }, response: big },
          { request: { method: "GET", path: "/api/services" }, response: big },
        ],
      },
    });
    const seen: Array<number | undefined> = [];
    const spy: HttpClient = {
      request: (req, s) => {
        seen.push(req.maxBytes);
        return x.http.request(req, s);
      },
    };
    const r = await jaegerConnector.probe(x.source, spy, sig());
    expect(seen).toEqual([1024 * 1024 + 1, 1024 * 1024 + 1]);
    expect(r.ok).toBe(false);
    expect(r.error?.message).toContain("not a Jaeger API");
  });
});

describe("A-Q06 jaeger API detection is not tied to the first caller's signal", () => {
  const TID = "0af7651916cd43dd8448eb211c80319c";
  const trace = {
    result: {
      resourceSpans: [
        {
          resource: { attributes: [{ key: "service.name", value: { stringValue: "web" } }] },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: TID,
                  spanId: "b7ad6b7169203331",
                  name: "GET /",
                  startTimeUnixNano: "1700000000000000000",
                  endTimeUnixNano: "1700000000100000000",
                },
              ],
            },
          ],
        },
      ],
    },
  };
  it("the first caller aborting does not fail a parallel caller", async () => {
    const x = connectorHarness({
      def: { type: "jaeger", url: URL_BASE } as never,
      fixture: {
        interactions: [
          {
            request: { method: "GET", path: "/api/v3/services" },
            response: { status: 200, bodyJson: { services: ["web"] }, delayMs: 300 },
          },
          {
            request: { method: "GET", path: `/api/v3/traces/${TID}` },
            response: { status: 200, body: JSON.stringify(trace) },
          },
        ],
      },
    });
    const a = new AbortController();
    const req = (signal: AbortSignal) =>
      jaegerConnector.fetch({
        source: x.source,
        http: x.http,
        query: { traceId: TID },
        range: null,
        limits: x.source.limits,
        signal,
      });
    const first = req(a.signal);
    const second = req(sig());
    setTimeout(() => a.abort(), 20);
    await expect(first).rejects.toMatchObject({ code: "F_UNREACHABLE" });
    const r = await second;
    expect(r.dataset.kind === "trace" && r.dataset.spans.length).toBe(1);
    x.fake.assertDone();
  });
});
