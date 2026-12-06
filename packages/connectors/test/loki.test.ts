import { describe, expect, it } from "vitest";
import { isFetchError, type FetchError, type FetchLimits, type ResolvedRange } from "@miraviz/core";
import { lokiConnector } from "../src/loki.js";
import { CONNECTORS } from "../src/index.js";
import { connectorHarness, type Interaction } from "./harness/index.js";
import { URL_BASE, sig } from "./helpers.js";

const range: ResolvedRange = { fromMs: 1_700_000_000_000, toMs: 1_700_000_120_000, stepMs: 60_000 };
const START = "1700000000000000000";
const END = "1700000120000000000";

function h(interactions: Interaction[], d: Record<string, unknown> = {}, env = {}) {
  return connectorHarness({
    def: { type: "loki", url: URL_BASE, ...d } as never,
    fixture: { interactions },
    env,
  });
}
const qr = (over: Record<string, string> = {}): Record<string, string> => ({
  query: '{app="a"}',
  limit: "5000",
  direction: "backward",
  start: START,
  end: END,
  step: "60",
  ...over,
});
const page = (
  values: Array<[string, string]>,
  stream: Record<string, string> = { app: "a", level: "error" },
): Interaction["response"] => ({
  status: 200,
  bodyJson: {
    status: "success",
    data: { resultType: "streams", result: values.length ? [{ stream, values }] : [] },
  },
});
const get = (query: Record<string, string>, response: Interaction["response"]): Interaction => ({
  request: { method: "GET", path: "/loki/api/v1/query_range", query },
  response,
});

async function run(
  x: ReturnType<typeof h>,
  over: { expr?: string; limits?: Partial<FetchLimits>; range?: ResolvedRange | null } = {},
) {
  return lokiConnector.fetch({
    source: x.source,
    http: x.http,
    query: { expr: over.expr ?? '{app="a"}' },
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
const ns = (ms: number, extra = 0): string => `${ms}${String(extra).padStart(6, "0")}`;
/** The `end` of the page after one whose oldest entry is at `ms`: Loki's end is exclusive, so oldest + 1 ns. */
const endAfter = (ms: number): string => (BigInt(ns(ms)) + 1n).toString();

describe("loki fetch", () => {
  it("is registered, not timeless", () => {
    expect(CONNECTORS.loki).toBe(lokiConnector);
    expect(lokiConnector.timeless).toBe(false);
  });

  it("formats the request (GET, ns start/end, step in s, backward) and parses loki-streams", async () => {
    const x = h([
      get(
        qr(),
        page([
          [ns(1_700_000_050_000), "boom"],
          [ns(1_700_000_040_000), "ok"],
        ]),
      ),
      get(qr({ end: endAfter(1_700_000_040_000) }), page([])),
    ]);
    const r = await run(x);
    x.fake.assertDone();
    expect(r.format).toBe("loki-streams");
    expect(r.truncation.truncated).toBe(false);
    const d = r.dataset as {
      kind: string;
      entries: Array<{ ts: number; level?: string; message: string }>;
    };
    expect(d.kind).toBe("log");
    expect(d.entries.map((e) => e.message)).toEqual(["boom", "ok"]);
    expect(d.entries[0]?.level).toBe("error");
    expect(x.fake.calls[0]?.method).toBe("GET");
  });

  it("keeps paging with end = oldest ns + 1, drops repeats at that timestamp, stops on an empty page", async () => {
    const t1 = 1_700_000_100_000;
    const t2 = 1_700_000_090_000;
    const x = h([
      get(
        qr({ limit: "4" }),
        page([
          [ns(t1), "a"],
          [ns(t2), "b"],
        ]),
      ),
      get(
        qr({ limit: "2", end: endAfter(t2) }),
        page([
          [ns(t2), "b"],
          [ns(t2), "b2"],
        ]),
      ),
      get(qr({ limit: "1", end: endAfter(t2) }), page([])),
    ]);
    const r = await run(x, { limits: { maxLogLines: 4 } });
    x.fake.assertDone();
    const d = r.dataset as { entries: Array<{ message: string }> };
    expect(d.entries.map((e) => e.message).sort()).toEqual(["a", "b", "b2"]);
    expect(r.truncation.truncated).toBe(false);
  });

  it("stops at the line limit and flags maxLogLines truncation", async () => {
    const x = h([
      get(
        qr({ limit: "2" }),
        page([
          [ns(1_700_000_100_000), "a"],
          [ns(1_700_000_090_000), "b"],
        ]),
      ),
    ]);
    const r = await run(x, { limits: { maxLogLines: 2 } });
    x.fake.assertDone();
    expect(r.truncation).toEqual({ truncated: true, hits: [{ limit: "maxLogLines", max: 2 }] });
    expect((r.dataset as { truncation: unknown }).truncation).toBe(r.truncation);
  });

  it("caps the page size at 5000", async () => {
    const x = h([get(qr({ limit: "5000" }), page([]))]);
    await run(x, { limits: { maxLogLines: 100_000 } });
    x.fake.assertDone();
  });

  it("stops when the oldest entry reaches start", async () => {
    const x = h([
      get(
        qr(),
        page([
          [ns(1_700_000_050_000), "a"],
          [START, "edge"],
        ]),
      ),
    ]);
    const r = await run(x);
    x.fake.assertDone();
    expect((r.dataset as { entries: unknown[] }).entries).toHaveLength(2);
  });

  it("stops and flags truncation when a full page brings nothing new (no infinite loop)", async () => {
    const t = 1_700_000_100_000;
    const x = h([
      get(
        qr({ limit: "4" }),
        page([
          [ns(t), "a"],
          [ns(t), "b"],
        ]),
      ),
      get(
        qr({ limit: "2", end: endAfter(t) }),
        page([
          [ns(t), "a"],
          [ns(t), "b"],
        ]),
      ),
    ]);
    const r = await run(x, { limits: { maxLogLines: 4 } });
    x.fake.assertDone();
    expect((r.dataset as { entries: unknown[] }).entries).toHaveLength(2);
    expect(r.truncation).toEqual({ truncated: true, hits: [{ limit: "maxLogLines", max: 4 }] });
  });

  it("a short page of only repeats ends silently (normal end of data)", async () => {
    const t = 1_700_000_100_000;
    const x = h([
      get(qr({ limit: "4" }), page([[ns(t), "a"]])),
      get(qr({ limit: "3", end: endAfter(t) }), page([[ns(t), "a"]])),
    ]);
    const r = await run(x, { limits: { maxLogLines: 4 } });
    x.fake.assertDone();
    expect((r.dataset as { entries: unknown[] }).entries).toHaveLength(1);
    expect(r.truncation.truncated).toBe(false);
  });

  it("[start,end) backend: a page boundary inside entries sharing one ns loses and duplicates nothing (Q01)", async () => {
    const t1 = 1_700_000_100_000;
    const t2 = 1_700_000_090_000;
    const t3 = 1_700_000_080_000;
    // Fake Loki data, newest first; x,y,z share one ns. The backend returns at most `cap` entries per page.
    const all: Array<[string, string]> = [
      [ns(t1), "a"],
      [ns(t2), "x"],
      [ns(t2), "y"],
      [ns(t2), "z"],
      [ns(t3), "w"],
    ];
    const lokiPage = (end: bigint, limit: number, cap: number) =>
      page(
        all
          .filter(([t]) => BigInt(t) < end && BigInt(t) >= BigInt(START))
          .slice(0, Math.min(limit, cap)),
      );
    const t2n = BigInt(ns(t2));
    const t3n = BigInt(ns(t3));
    const x = h([
      get(qr({ limit: "10" }), lokiPage(BigInt(END), 10, 3)), // a, x, y: boundary inside the group
      get(qr({ limit: "7", end: endAfter(t2) }), lokiPage(t2n + 1n, 7, 4)), // x, y, z, w
      get(qr({ limit: "5", end: endAfter(t3) }), lokiPage(t3n + 1n, 5, 4)), // w only: end
    ]);
    const r = await run(x, { limits: { maxLogLines: 10 } });
    x.fake.assertDone();
    const d = r.dataset as { entries: Array<{ message: string }> };
    expect(d.entries.map((e) => e.message).sort()).toEqual(["a", "w", "x", "y", "z"]);
    expect(r.truncation.truncated).toBe(false);
  });

  it("stops the sum of page bodies at maxResponseBytes, keeps the newest lines and flags truncation (Q05)", async () => {
    const t1 = 1_700_000_100_000;
    const t2 = 1_700_000_090_000;
    const p1 = page([
      [ns(t1), "a"],
      [ns(t2), "b"],
    ]);
    const bodyLen = JSON.stringify((p1 as { bodyJson: unknown }).bodyJson).length;
    const x = h([
      get(qr({ limit: "10" }), p1),
      get(
        qr({ limit: "8", end: endAfter(t2) }),
        page([
          [ns(t2), "b"],
          [ns(t2 - 1000), "c"],
        ]),
      ),
    ]);
    const r = await run(x, { limits: { maxLogLines: 10, maxResponseBytes: bodyLen + 10 } });
    x.fake.assertDone();
    const d = r.dataset as { entries: Array<{ message: string }> };
    expect(d.entries.map((e) => e.message)).toEqual(["a", "b"]);
    expect(r.truncation).toEqual({ truncated: true, hits: [{ limit: "maxLogLines", max: 10 }] });
  });

  it("a 200 body with status error is F_QUERY, or F_LIMIT on a size refusal (Q10)", async () => {
    const a = h([get(qr(), { status: 200, bodyJson: { status: "error", error: "parse error" } })]);
    const ea = await fails(run(a));
    expect(ea.code).toBe("F_QUERY");
    expect(ea.message).toContain("parse error");
    const b = h([
      get(qr(), {
        status: 200,
        bodyJson: { status: "error", error: "max entries limit per query exceeded" },
      }),
    ]);
    expect((await fails(run(b))).code).toBe("F_LIMIT");
  });

  it("takes the metric branch on resultType matrix (prometheus-matrix)", async () => {
    const x = h([
      get(qr({ query: 'rate({app="a"}[1m])' }), {
        status: 200,
        bodyJson: {
          status: "success",
          data: {
            resultType: "matrix",
            result: [
              {
                metric: { app: "a" },
                values: [
                  [1700000000, "1"],
                  [1700000060, "2"],
                ],
              },
            ],
          },
        },
      }),
    ]);
    const r = await run(x, { expr: 'rate({app="a"}[1m])' });
    x.fake.assertDone();
    expect(r.format).toBe("prometheus-matrix");
    expect((r.dataset as { kind: string }).kind).toBe("metric");
  });

  it("rejects a missing range, invalid range or empty expr with F_QUERY before any request", async () => {
    const x = h([]);
    expect((await fails(run(x, { range: null }))).code).toBe("F_QUERY");
    expect((await fails(run(x, { range: { ...range, toMs: range.fromMs } }))).code).toBe("F_QUERY");
    expect((await fails(run(x, { range: { ...range, stepMs: 0 } }))).code).toBe("F_QUERY");
    expect((await fails(run(x, { expr: "" }))).code).toBe("F_QUERY");
    expect(x.fake.calls).toHaveLength(0);
  });

  it("maps an unexpected resultType to F_QUERY", async () => {
    const x = h([
      get(qr(), {
        status: 200,
        bodyJson: { status: "success", data: { resultType: "vector", result: [] } },
      }),
    ]);
    expect((await fails(run(x))).code).toBe("F_QUERY");
  });
});

describe("loki errors", () => {
  const cases: Array<[number, string]> = [
    [401, "F_AUTH"],
    [403, "F_AUTH"],
    [400, "F_QUERY"],
    [504, "F_TIMEOUT"],
    [503, "F_UNREACHABLE"],
  ];
  for (const [status, code] of cases) {
    it(`HTTP ${status} -> ${code}`, async () => {
      const x = h([get(qr(), { status, body: "parse error at line 1" })]);
      expect((await fails(run(x))).code).toBe(code);
    });
  }

  it("passes the backend text through cut to 300 and sanitized", async () => {
    const x = h([get(qr(), { status: 400, body: `parse error \u001b[31m${"x".repeat(1000)}` })]);
    const e = await fails(run(x));
    expect(e.code).toBe("F_QUERY");
    expect(e.message.length).toBeLessThanOrEqual(300);
    expect(e.message).not.toContain("\u001b");
    expect(e.message).toContain("parse error");
  });

  it("maps max entries refusal to F_LIMIT", async () => {
    const x = h([
      get(qr(), {
        status: 400,
        body: "max entries limit per query exceeded, limit > max_entries_limit (5000 > 1000)",
      }),
    ]);
    expect((await fails(run(x))).code).toBe("F_LIMIT");
  });

  it("maps a connection refusal to F_UNREACHABLE and a slow backend to F_TIMEOUT", async () => {
    const a = h([get(qr(), { networkError: "ECONNREFUSED" })]);
    expect((await fails(run(a))).code).toBe("F_UNREACHABLE");
    const b = h([get(qr(), { delayMs: 200, status: 200, body: "{}" })], {
      limits: { timeoutMs: 20 },
    });
    expect((await fails(run(b))).code).toBe("F_TIMEOUT");
  });

  it("maps an unparsable body to F_QUERY and an oversized one to F_LIMIT", async () => {
    const a = h([get(qr(), { status: 200, body: "<html>" })]);
    expect((await fails(run(a))).code).toBe("F_QUERY");
    const b = h([get(qr(), { status: 200, body: "x".repeat(2000) })], {
      limits: { maxResponseBytes: 100 },
    });
    expect((await fails(run(b))).code).toBe("F_LIMIT");
  });

  it("never leaks the secret in errors", async () => {
    const secret = "tok-SECRET-123";
    const x = h(
      [get(qr(), { status: 400, body: `bad token ${secret}` })],
      { auth: { type: "bearer", tokenEnv: "T" } },
      { T: secret },
    );
    const e = await fails(run(x));
    expect(JSON.stringify(e.message)).not.toContain(secret);
    expect(x.fake.calls[0]?.headers["authorization"]).toBe(`Bearer ${secret}`);
  });
});

describe("loki probe", () => {
  const probe = (x: ReturnType<typeof h>) => lokiConnector.probe(x.source, x.http, sig());
  const labels = (response: Interaction["response"]): Interaction => ({
    request: { method: "GET", path: "/loki/api/v1/labels" },
    response,
  });

  it("ok on 2xx JSON status success", async () => {
    const x = h([labels({ status: 200, bodyJson: { status: "success", data: ["app"] } })]);
    const r = await probe(x);
    expect(r.ok).toBe(true);
    expect(r.type).toBe("loki");
  });
  it("not ok on a 200 that is not Loki JSON (D-47 style)", async () => {
    const r = await probe(h([labels({ status: 200, body: "<html>hi</html>" })]));
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe("F_QUERY");
  });
  it("not ok with F_AUTH on 401, F_UNREACHABLE when down; never throws", async () => {
    expect((await probe(h([labels({ status: 401 })]))).error?.code).toBe("F_AUTH");
    expect((await probe(h([labels({ networkError: "ECONNREFUSED" })]))).error?.code).toBe(
      "F_UNREACHABLE",
    );
  });
  it("honours a url path prefix", async () => {
    const x = h(
      [
        {
          request: { method: "GET", path: "/pre/loki/api/v1/labels" },
          response: { status: 200, bodyJson: { status: "success" } },
        },
      ],
      { url: `${URL_BASE}/pre` },
    );
    expect((await probe(x)).ok).toBe(true);
  });
});
