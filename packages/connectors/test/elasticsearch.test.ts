import { describe, expect, it } from "vitest";
import { isFetchError, type FetchError, type FetchLimits, type ResolvedRange } from "@miraviz/core";
import { elasticsearchConnector } from "../src/elasticsearch.js";
import { CONNECTORS } from "../src/index.js";
import { connectorHarness, type Interaction } from "./harness/index.js";
import { URL_BASE, sig } from "./helpers.js";

const range: ResolvedRange = { fromMs: 1_700_000_000_000, toMs: 1_700_000_120_000, stepMs: 60_000 };
const userQuery = { match: { service: "api" } };
const query = {
  index: "logs-*,app-1",
  query: userQuery,
  timeField: "@timestamp",
  fields: { message: "msg", level: "lvl", labels: ["host"] },
};

function h(interactions: Interaction[], d: Record<string, unknown> = {}, env = {}) {
  return connectorHarness({
    def: { type: "elasticsearch", url: URL_BASE, ...d } as never,
    fixture: { interactions },
    env,
  });
}
const body = (size: number, searchAfter?: unknown[]) => ({
  query: {
    bool: {
      filter: [
        userQuery,
        {
          range: {
            "@timestamp": {
              gte: 1_700_000_000_000,
              lte: 1_700_000_120_000,
              format: "epoch_millis",
            },
          },
        },
      ],
    },
  },
  sort: [{ "@timestamp": "desc" }, { _doc: "asc" }],
  size,
  ...(searchAfter ? { search_after: searchAfter } : {}),
});
const post = (
  b: unknown,
  response: Interaction["response"],
  index = "logs-*%2Capp-1",
): Interaction => ({
  request: { method: "POST", path: `/${index}/_search`, bodyJson: b },
  response,
});
const hit = (n: number, ts = 1_700_000_000_000 + n * 1000) => ({
  _source: { "@timestamp": new Date(ts).toISOString(), msg: `m${n}`, lvl: "info", host: `h${n}` },
  sort: [ts, n],
});
const hits = (hs: unknown[]): Interaction["response"] => ({
  status: 200,
  bodyJson: { hits: { hits: hs } },
});

async function run(
  x: ReturnType<typeof h>,
  over: { limits?: Partial<FetchLimits>; range?: ResolvedRange | null; q?: unknown } = {},
) {
  return elasticsearchConnector.fetch({
    source: x.source,
    http: x.http,
    query: (over.q ?? query) as never,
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

describe("elasticsearch fetch", () => {
  it("is registered, not timeless", () => {
    expect(CONNECTORS.elasticsearch).toBe(elasticsearchConnector);
    expect(elasticsearchConnector.timeless).toBe(false);
  });

  it("posts the contract body (range filter in epoch_millis, sort, size) and parses es-search with the fieldMap", async () => {
    const x = h([post(body(10000), hits([hit(2), hit(1)]))]);
    const r = await run(x);
    x.fake.assertDone();
    expect(r.format).toBe("es-search");
    const d = r.dataset as {
      entries: Array<{ message: string; level?: string; labels: Record<string, string> }>;
    };
    expect(d.entries.map((e) => e.message)).toEqual(["m2", "m1"]);
    expect(d.entries[0]?.level).toBe("info");
    expect(d.entries[0]?.labels).toEqual({ host: "h2" });
    expect(x.fake.calls[0]?.headers["content-type"]).toContain("application/json");
    expect(r.truncation.truncated).toBe(false);
  });

  it("caps the page at 10000 and pages with search_after until a short page", async () => {
    const page1 = Array.from({ length: 10000 }, (_, i) => hit(i + 1, 1_700_000_100_000 - i));
    const last = page1[page1.length - 1] as { sort: unknown[] };
    const x = h([
      post(body(10000), hits(page1)),
      post(body(10000, last.sort), hits([hit(20000, 1_700_000_000_500)])),
    ]);
    const r = await run(x);
    x.fake.assertDone();
    expect((r.dataset as { entries: unknown[] }).entries).toHaveLength(10001);
    expect(r.truncation.truncated).toBe(false);
  });

  it("requests size+1 on the final page and flags truncation exactly (Q09)", async () => {
    const x = h([post(body(3), hits([hit(3), hit(2), hit(1)]))]);
    const r = await run(x, { limits: { maxLogLines: 2 } });
    x.fake.assertDone();
    expect(r.truncation).toEqual({ truncated: true, hits: [{ limit: "maxLogLines", max: 2 }] });
    expect((r.dataset as { entries: unknown[] }).entries).toHaveLength(2);
  });

  it("exactly maxLogLines hits and no more is not truncated (Q09)", async () => {
    const x = h([post(body(3), hits([hit(3), hit(2)]))]);
    const r = await run(x, { limits: { maxLogLines: 2 } });
    x.fake.assertDone();
    expect(r.truncation.truncated).toBe(false);
    expect((r.dataset as { entries: unknown[] }).entries).toHaveLength(2);
  });

  it("second page asks for remaining + 1", async () => {
    const p1 = Array.from({ length: 10000 }, (_, i) => hit(i + 1, 1_700_000_100_000 - i));
    const last = p1[p1.length - 1] as { sort: unknown[] };
    const x = h([
      post(body(10000), hits(p1)),
      post(
        body(4, last.sort),
        hits([
          hit(20001, 1_700_000_000_900),
          hit(20002, 1_700_000_000_800),
          hit(20003, 1_700_000_000_700),
        ]),
      ),
    ]);
    const r = await run(x, { limits: { maxLogLines: 10003 } });
    x.fake.assertDone();
    expect(r.truncation.truncated).toBe(false);
    expect((r.dataset as { entries: unknown[] }).entries).toHaveLength(10003);
  });

  it("stops the sum of page bodies at maxResponseBytes, keeps what it has and flags truncation (Q05)", async () => {
    const p1 = Array.from({ length: 10000 }, (_, i) => hit(i + 1, 1_700_000_100_000 - i));
    const last = p1[p1.length - 1] as { sort: unknown[] };
    const r1 = hits(p1);
    const len = JSON.stringify((r1 as { bodyJson: unknown }).bodyJson).length;
    const x = h([
      post(body(10000), r1),
      post(body(10000, last.sort), hits(p1.slice(0, 2))), // fetched, then dropped: sum would exceed the cap
    ]);
    const r = await run(x, { limits: { maxResponseBytes: len + 100 } });
    x.fake.assertDone();
    expect((r.dataset as { entries: unknown[] }).entries).toHaveLength(10000);
    expect(r.truncation.truncated).toBe(true);
  });

  it("timed_out or failed shards is F_QUERY with the first failure reason (Q03)", async () => {
    const a = h([
      post(body(10000), {
        status: 200,
        bodyJson: { timed_out: true, hits: { hits: [hit(1)] } },
      }),
    ]);
    expect((await fails(run(a))).code).toBe("F_QUERY");
    const reason = `shard blew up ${"r".repeat(900)}`;
    const b = h([
      post(body(10000), {
        status: 200,
        bodyJson: {
          timed_out: false,
          _shards: {
            total: 3,
            failed: 1,
            failures: [{ shard: 0, reason: { type: "query_shard_exception", reason } }],
          },
          hits: { hits: [hit(1)] },
        },
      }),
    ]);
    const e = await fails(run(b));
    expect(e.code).toBe("F_QUERY");
    expect(e.message).toContain("query_shard_exception: shard blew up");
    expect(e.message.length).toBeLessThanOrEqual(300);
  });

  it("OpenSearch flavor sends the same request", async () => {
    const x = h([post(body(10000), hits([hit(1)]))], { flavor: "opensearch" });
    const r = await run(x);
    x.fake.assertDone();
    expect((r.dataset as { entries: unknown[] }).entries).toHaveLength(1);
  });

  it("encodes the index as one path segment and supports _all", async () => {
    const x = h([post(body(10000), hits([]), "_all")]);
    await run(x, { q: { ...query, index: "_all" } });
    x.fake.assertDone();
  });

  it("rejects bad shape, missing or invalid range with F_QUERY before any request", async () => {
    const x = h([]);
    expect((await fails(run(x, { range: null }))).code).toBe("F_QUERY");
    expect((await fails(run(x, { range: { ...range, stepMs: 0 } }))).code).toBe("F_QUERY");
    expect((await fails(run(x, { q: { ...query, index: "" } }))).code).toBe("F_QUERY");
    expect((await fails(run(x, { q: { ...query, fields: {} } }))).code).toBe("F_QUERY");
    for (const index of ["_hidden", "a/b", "a?b", "a#b", "x".repeat(257)]) {
      expect((await fails(run(x, { q: { ...query, index } }))).code).toBe("F_QUERY");
    }
    const f = (fields: unknown) => run(x, { q: { ...query, fields } });
    expect((await fails(f({ message: "m", labels: "host" }))).code).toBe("F_QUERY");
    expect((await fails(f({ message: "m", labels: ["a", 1] }))).code).toBe("F_QUERY");
    expect((await fails(f({ message: "m", level: 5 }))).code).toBe("F_QUERY");
    expect(x.fake.calls).toHaveLength(0);
  });

  it("maps a hit without _source to F_QUERY", async () => {
    const x = h([post(body(10000), hits([{ sort: [1] }]))]);
    expect((await fails(run(x))).code).toBe("F_QUERY");
  });
});

describe("elasticsearch errors", () => {
  const b = body(10000);
  const cases: Array<[number, string]> = [
    [401, "F_AUTH"],
    [403, "F_AUTH"],
    [400, "F_QUERY"],
    [404, "F_QUERY"],
    [504, "F_TIMEOUT"],
    [503, "F_UNREACHABLE"],
  ];
  for (const [status, code] of cases) {
    it(`HTTP ${status} -> ${code}`, async () => {
      const x = h([post(b, { status, bodyJson: { error: { type: "x", reason: "bad thing" } } })]);
      expect((await fails(run(x))).code).toBe(code);
    });
  }
  it("passes the ES error reason through, cut to 300", async () => {
    const x = h([
      post(b, {
        status: 400,
        bodyJson: { error: { type: "parsing_exception", reason: "r".repeat(900) } },
      }),
    ]);
    const e = await fails(run(x));
    expect(e.message.length).toBeLessThanOrEqual(300);
    expect(e.message).toContain("parsing_exception");
  });
  it("max_result_window -> F_LIMIT", async () => {
    const x = h([
      post(b, {
        status: 400,
        bodyJson: {
          error: {
            type: "illegal_argument_exception",
            reason:
              "Result window is too large, from + size must be less than or equal to: [10000] see max_result_window",
          },
        },
      }),
    ]);
    expect((await fails(run(x))).code).toBe("F_LIMIT");
  });
  it("oversized -> F_LIMIT; garbage -> F_QUERY; timeout; refused", async () => {
    const a = h([post(b, { status: 200, body: "x".repeat(2000) })], {
      limits: { maxResponseBytes: 100 },
    });
    expect((await fails(run(a))).code).toBe("F_LIMIT");
    const g = h([post(b, { status: 200, body: "nope" })]);
    expect((await fails(run(g))).code).toBe("F_QUERY");
    const t = h([post(b, { status: 200, body: "{}", delayMs: 200 })], {
      limits: { timeoutMs: 20 },
    });
    expect((await fails(run(t))).code).toBe("F_TIMEOUT");
    const n = h([post(b, { networkError: "ECONNREFUSED" })]);
    expect((await fails(run(n))).code).toBe("F_UNREACHABLE");
  });
  it("apikey auth sent; secret never in errors", async () => {
    const secret = "key-SECRET-789";
    const x = h(
      [post(b, { status: 400, bodyJson: { error: { type: "t", reason: `bad ${secret}` } } })],
      { auth: { type: "apikey", keyEnv: "K" } },
      { K: secret },
    );
    const e = await fails(run(x));
    expect(e.message).not.toContain(secret);
    expect(x.fake.calls[0]?.headers["authorization"]).toBe(`ApiKey ${secret}`);
  });
});

describe("elasticsearch probe", () => {
  const probe = (x: ReturnType<typeof h>) => elasticsearchConnector.probe(x.source, x.http, sig());
  const root = (response: Interaction["response"]): Interaction => ({
    request: { method: "GET", path: "/" },
    response,
  });
  it("ok on 2xx with version.number (ES and OpenSearch)", async () => {
    expect(
      (await probe(h([root({ status: 200, bodyJson: { version: { number: "8.15.0" } } })]))).ok,
    ).toBe(true);
    expect(
      (
        await probe(
          h(
            [
              root({
                status: 200,
                bodyJson: { version: { number: "2.17.0", distribution: "opensearch" } },
              }),
            ],
            { flavor: "opensearch" },
          ),
        )
      ).ok,
    ).toBe(true);
  });
  it("not ok on a foreign 200", async () => {
    const r = await probe(h([root({ status: 200, body: "<html></html>" })]));
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe("F_QUERY");
  });
  it("maps errors, never throws", async () => {
    expect((await probe(h([root({ status: 401 })]))).error?.code).toBe("F_AUTH");
    expect((await probe(h([root({ networkError: "ECONNREFUSED" })]))).error?.code).toBe(
      "F_UNREACHABLE",
    );
  });
});
