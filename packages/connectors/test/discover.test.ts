// D2 (D-168, contracts §5.2.4): `sources discover` per connector type against recorded HTTP, plus the bounds.
import { describe, expect, it } from "vitest";
import {
  DISCOVER_KINDS,
  DISCOVER_NAME_MAX_BYTES,
  isFetchError,
  protoReader,
  protoWrite,
  type DiscoverRequest,
  type FetchError,
  type HttpClient,
  type HttpRequest,
} from "@miraviz/core";
import { checkDiscoverRequest, cleanName, cutUtf8, discover } from "../src/discover.js";
import { discoverSource } from "../src/index.js";
import { createSharedHttp } from "../src/http.js";
import { createFakeFetch, type Interaction } from "./harness/index.js";
import { URL_BASE, harness, sig } from "./helpers.js";

const RANGE = { fromMs: 1_700_000_000_000, toMs: 1_700_003_600_000 };
const rq = (
  kind: DiscoverRequest["kind"],
  over: Partial<DiscoverRequest> = {},
): DiscoverRequest => ({
  kind,
  range: RANGE,
  limit: 500,
  ...over,
});
const get = (
  path: string,
  response: Interaction["response"],
  query?: Record<string, string>,
): Interaction => ({
  request: { method: "GET", path, ...(query ? { query } : {}) },
  response,
});
const P_TIME = { start: "1700000000", end: "1700003600" };
const L_TIME = { start: "1700000000000000000", end: "1700003600000000000" };
const PQ = { ...{ start: "1700000000", end: "1700003600" }, limit: "501" };
const V_TIME = { start: "2023-11-14T22:13:20.000Z", end: "2023-11-14T23:13:20.000Z" };

async function fails(p: Promise<unknown>): Promise<FetchError> {
  try {
    await p;
  } catch (e) {
    if (isFetchError(e)) return e;
    throw e;
  }
  throw new Error("expected a FetchError");
}

/** An HttpClient that records each request (bytes included) before passing it on. */
function recording(http: HttpClient): { http: HttpClient; reqs: HttpRequest[] } {
  const reqs: HttpRequest[] = [];
  return {
    reqs,
    http: { request: (r, s) => (reqs.push(r), http.request(r, s)) },
  };
}

describe("checkDiscoverRequest", () => {
  it("accepts each type's kinds and refuses the others", () => {
    expect(checkDiscoverRequest("prometheus", rq("metrics"))).toBeUndefined();
    expect(checkDiscoverRequest("prometheus", rq("services"))).toMatch(
      /prometheus sources cannot discover services; kinds: metrics, labels, label-values/,
    );
    for (const kinds of Object.values(DISCOVER_KINDS)) {
      for (const k of kinds) {
        const r = rq(k, k === "label-values" ? { label: "job" } : {});
        expect(checkDiscoverRequest("prometheus", r) === undefined).toBe(
          DISCOVER_KINDS.prometheus.includes(k),
        );
      }
    }
  });

  it("checks limit, range, label, service and match", () => {
    expect(checkDiscoverRequest("prometheus", rq("metrics", { limit: 0 }))).toMatch(/--limit/);
    expect(checkDiscoverRequest("prometheus", rq("metrics", { limit: 1001 }))).toMatch(/--limit/);
    expect(
      checkDiscoverRequest("prometheus", rq("metrics", { range: { fromMs: 5, toMs: 5 } })),
    ).toMatch(/--from must be before --to/);
    expect(checkDiscoverRequest("prometheus", rq("label-values"))).toMatch(/needs --label/);
    expect(checkDiscoverRequest("prometheus", rq("label-values", { label: "a/b" }))).toMatch(
      /label name/,
    );
    expect(checkDiscoverRequest("prometheus", rq("metrics", { label: "job" }))).toMatch(
      /only used with --kind label-values/,
    );
    expect(
      checkDiscoverRequest("victorialogs", rq("label-values", { label: "k8s.pod/name" })),
    ).toBeUndefined();
    expect(
      checkDiscoverRequest("tempo", rq("label-values", { label: "span.http.method" })),
    ).toBeUndefined();
    expect(checkDiscoverRequest("tempo", rq("label-values", { label: "a/b" }))).toMatch(/TraceQL/);
    expect(checkDiscoverRequest("jaeger", rq("operations"))).toMatch(/needs --service/);
    expect(checkDiscoverRequest("tempo", rq("operations"))).toBeUndefined();
    expect(checkDiscoverRequest("jaeger", rq("operations", { service: "a/b" }))).toMatch(
      /must not contain/,
    );
    expect(checkDiscoverRequest("jaeger", rq("services", { service: "x" }))).toMatch(
      /only used with --kind operations/,
    );
    expect(checkDiscoverRequest("tempo", rq("operations", { service: "x", match: "{}" }))).toMatch(
      /not both/,
    );
    expect(checkDiscoverRequest("jaeger", rq("services", { match: "x" }))).toMatch(
      /not supported for jaeger/,
    );
    expect(checkDiscoverRequest("elasticsearch", rq("labels", { match: "_all/x" }))).toMatch(
      /index pattern/,
    );
    expect(checkDiscoverRequest("prometheus", rq("metrics", { match: "a\nb" }))).toMatch(/control/);
    expect(checkDiscoverRequest("prometheus", rq("metrics", { match: "x".repeat(4097) }))).toMatch(
      /4096/,
    );
  });
});

describe("name pipeline", () => {
  it("cuts to the byte cap, never inside a code point", () => {
    expect(cutUtf8("abc", 256)).toBe("abc");
    const emoji = "a".repeat(251) + "😀😀"; // 251 + 4 + 4 bytes
    const cut = cutUtf8(emoji, 256);
    expect(cut).toBe(`${"a".repeat(251)}…`);
    expect(new TextEncoder().encode(cut).length).toBeLessThanOrEqual(256);
    expect(/[\ud800-\udfff]/.test(cut)).toBe(false);
  });

  it("D-189: keeps the name exact (controls, bidi, whitespace); scrubs a secret before any cut", () => {
    const scrub = (t: string): string => t.split("tok-123").join("***");
    expect(cleanName(scrub, "a\x1b[31mred\x1b[0m‮\u0007b")).toBe("a\x1b[31mred\x1b[0m‮\u0007b");
    expect(cleanName(scrub, " a  b ")).toBe(" a  b ");
    expect(cleanName(scrub, "a\tb")).toBe("a\tb");
    expect(cleanName(scrub, "  ")).toBe("  ");
    expect(cleanName(scrub, "x-tok-123-y")).toBe("x-***-y");
    // a secret split by a control character is still scrubbed (the sanitized scrubbed form is used)
    expect(cleanName(scrub, "tok-\x01123")).toBe("***");
    expect(cleanName(scrub, "pre-tok-\x01123-post")).toBe("pre-***-post");
    const long = `${"a".repeat(250)}tok-123`;
    expect(cleanName(scrub, long)).toBe(`${"a".repeat(250)}***`);
  });

  it("Q02: a secret split by an escape start or an invisible character is scrubbed", () => {
    const scrub = (t: string): string => t.split("secret").join("***");
    // the secret holds "[": the escape start splits it, and the §11 sanitizer would eat "\x1b[c" as a CSI sequence
    const scrubBr = (t: string): string => t.split("se[cret").join("***");
    expect(cleanName(scrubBr, "se\x1b[cret")).toBe("***");
    expect(cleanName(scrubBr, "x-se\x1b[cret-y")).toBe("x-***-y");
    expect(cleanName(scrub, "se\u00adcret")).toBe("***");
    expect(cleanName(scrub, "se\u200bcret")).toBe("***");
    expect(cleanName(scrub, "x-se\u00adcret-y")).toBe("x-***-y");
    expect(cleanName(scrub, "a\u00adb")).toBe("a\u00adb"); // no secret: exact
    // the same secret split two different ways in one name: both are scrubbed
    expect(cleanName(scrub, "se\x01cret|se\u00adcret")).toBe("***|***");
    expect(cleanName(scrub, "se\u00adcret|se\x01cret|secret")).toBe("***|***|***");
  });

  it("D-189: a 256-byte cut ends with … and is code point safe, on exact names", () => {
    const id = (t: string): string => t;
    const cut = cleanName(id, `\u202e${"😀".repeat(100)}`);
    expect(new TextEncoder().encode(cut).length).toBeLessThanOrEqual(DISCOVER_NAME_MAX_BYTES);
    expect(cut.endsWith("…")).toBe(true);
    expect(cut.startsWith("\u202e")).toBe(true);
    expect(/[\ud800-\udfff]/.test(cut.replace(/\p{Extended_Pictographic}/gu, ""))).toBe(false);
  });
});

describe("prometheus", () => {
  const def = {
    type: "prometheus",
    auth: { type: "bearer", tokenEnv: "MIRAVIZ_T" },
  } as const;
  const env = { MIRAVIZ_T: "fake-token-123" };
  const ok = (data: unknown, extra: Record<string, unknown> = {}) => ({
    status: 200,
    bodyJson: { status: "success", data, ...extra },
  });

  it("metrics: __name__ values with start, end, limit + 1 and match[]; sorted, deduplicated", async () => {
    const x = harness(
      [
        get("/api/v1/label/__name__/values", ok(["up", "b_total", "a_total", "up"]), {
          ...P_TIME,
          limit: "501",
          "match[]": '{job="api"}',
        }),
      ],
      def,
      env,
    );
    const r = await discover(x.source, x.http, rq("metrics", { match: '{job="api"}' }), sig());
    x.fake.assertDone();
    expect(r).toEqual({ names: ["a_total", "b_total", "up"], truncated: false });
    expect(x.fake.calls[0]?.headers["authorization"]).toBe("Bearer fake-token-123");
  });

  it("labels and label-values", async () => {
    const x = harness(
      [
        get("/api/v1/labels", ok(["job", "__name__"]), { ...P_TIME, limit: "3" }),
        get("/api/v1/label/job/values", ok(["b", "a", "c"]), { ...P_TIME, limit: "3" }),
      ],
      def,
      env,
    );
    expect(await discover(x.source, x.http, rq("labels", { limit: 2 }), sig())).toEqual({
      names: ["__name__", "job"],
      truncated: false,
    });
    expect(
      await discover(x.source, x.http, rq("label-values", { label: "job", limit: 2 }), sig()),
    ).toEqual({ names: ["a", "b"], truncated: true });
    x.fake.assertDone();
  });

  it("a truncation warning flags truncated", async () => {
    const x = harness(
      [get("/api/v1/labels", ok(["a"], { warnings: ["results truncated due to limit"] }), PQ)],
      def,
      env,
    );
    expect((await discover(x.source, x.http, rq("labels"), sig())).truncated).toBe(true);
  });

  it("status error is F_QUERY with the backend message; a size refusal is F_LIMIT", async () => {
    const x = harness(
      [
        get(
          "/api/v1/labels",
          { status: 400, bodyJson: { status: "error", error: "bad match[]" } },
          PQ,
        ),
        get(
          "/api/v1/labels",
          { status: 200, bodyJson: { status: "error", error: "too many series" } },
          PQ,
        ),
        get("/api/v1/labels", { status: 200, body: "<html>" }, PQ),
      ],
      def,
      env,
    );
    const e1 = await fails(discover(x.source, x.http, rq("labels"), sig()));
    expect(e1.code).toBe("F_QUERY");
    expect(e1.message).toContain("bad match[]");
    expect((await fails(discover(x.source, x.http, rq("labels"), sig()))).code).toBe("F_LIMIT");
    const e3 = await fails(discover(x.source, x.http, rq("labels"), sig()));
    expect(e3).toMatchObject({
      code: "F_QUERY",
      message: "unexpected response from src: not JSON",
    });
  });

  it("a secret echoed in a name or an error is scrubbed", async () => {
    const x = harness(
      [
        get("/api/v1/labels", ok(["ok", "leak-fake-token-123", "Bearer%20fake-token-123"]), PQ),
        get("/api/v1/labels", { status: 400, body: "token fake-token-123 rejected" }, PQ),
      ],
      def,
      env,
    );
    const r = await discover(x.source, x.http, rq("labels"), sig());
    expect(JSON.stringify(r)).not.toContain("fake-token-123");
    expect(r.names).toEqual(["Bearer%20***", "leak-***", "ok"]);
    const e = await fails(discover(x.source, x.http, rq("labels"), sig()));
    expect(e.message).not.toContain("fake-token-123");
  });

  it("hostile names: controls, huge names, non-strings, many names", async () => {
    const many = Array.from({ length: 5000 }, (_, i) => `m${String(i).padStart(5, "0")}`);
    const x = harness(
      [
        get(
          "/api/v1/labels",
          ok([
            "\x1b]0;title\x07evil\x1b[2J",
            "x".repeat(100_000),
            42,
            null,
            { a: 1 },
            "\u0000\u200b",
            "  ",
            "",
          ]),
          PQ,
        ),
        get("/api/v1/label/__name__/values", ok(many), PQ),
      ],
      def,
      env,
    );
    const r = await discover(x.source, x.http, rq("labels"), sig());
    // exact names (D-189): only "" would be dropped; the whitespace-only name is kept
    expect(r.names).toEqual([
      "\u0000\u200b",
      "\x1b]0;title\x07evil\x1b[2J",
      "  ",
      `${"x".repeat(DISCOVER_NAME_MAX_BYTES - 3)}…`,
    ]);
    const m = await discover(x.source, x.http, rq("metrics"), sig());
    expect(m.names).toHaveLength(500);
    expect(m.names[0]).toBe("m00000");
    expect(m.names[499]).toBe("m00499");
    expect(m.truncated).toBe(true);
  });

  it("timeout, redirect and body caps", async () => {
    const x = harness(
      [
        get(
          "/api/v1/labels",
          { status: 200, bodyJson: { status: "success", data: [] }, delayMs: 300 },
          PQ,
        ),
        get("/api/v1/labels", { status: 302, headers: { location: "https://evil.test/x" } }, PQ),
      ],
      { ...def, limits: { timeoutMs: 50 } },
      env,
    );
    expect((await fails(discover(x.source, x.http, rq("labels"), sig()))).code).toBe("F_TIMEOUT");
    const red = await fails(discover(x.source, x.http, rq("labels"), sig()));
    expect(red.code).toBe("F_UNREACHABLE");
    expect(red.message).toContain("redirect to evil.test not followed");
    expect(x.fake.calls.every((c) => c.redirect === "manual")).toBe(true);
    const y = harness(
      [
        get(
          "/api/v1/labels",
          { status: 200, bodyRepeat: { text: "x".repeat(1024), count: 8193 } },
          PQ,
        ),
      ],
      def,
      env,
    );
    const big = await fails(discover(y.source, y.http, rq("labels"), sig()));
    expect(big.code).toBe("F_LIMIT");
    expect(big.message).toContain("8388608 bytes");
  });

  it("the source's smaller maxResponseBytes wins", async () => {
    const x = harness(
      [get("/api/v1/labels", ok(["a".repeat(2000)]), PQ)],
      { ...def, limits: { maxResponseBytes: 1000 } },
      env,
    );
    const e = await fails(discover(x.source, x.http, rq("labels"), sig()));
    expect(e.code).toBe("F_LIMIT");
    expect(e.message).toContain("1000 bytes");
  });
});

describe("loki", () => {
  it("labels and label-values in ns with the stream selector as query; no data is an empty list", async () => {
    const x = harness([
      get(
        "/loki/api/v1/labels",
        { status: 200, bodyJson: { status: "success", data: ["service", "level"] } },
        {
          ...L_TIME,
          query: '{service="a"}',
        },
      ),
      get(
        "/loki/api/v1/label/level/values",
        { status: 200, bodyJson: { status: "success" } },
        L_TIME,
      ),
    ]);
    expect(
      await discover(x.source, x.http, rq("labels", { match: '{service="a"}' }), sig()),
    ).toEqual({
      names: ["level", "service"],
      truncated: false,
    });
    expect(await discover(x.source, x.http, rq("label-values", { label: "level" }), sig())).toEqual(
      {
        names: [],
        truncated: false,
      },
    );
    x.fake.assertDone();
  });
});

describe("victorialogs", () => {
  it("field names, field values and streams (hits dropped)", async () => {
    const vals = (v: string[]) => ({
      status: 200,
      bodyJson: { values: v.map((value) => ({ value, hits: 99 })) },
    });
    const x = harness(
      [
        get("/select/logsql/field_names", vals(["_msg", "service"]), { ...V_TIME, query: "*" }),
        get("/select/logsql/field_values", vals(["b", "a"]), {
          ...V_TIME,
          query: "service:a",
          field: "level",
          limit: "501",
        }),
        get("/select/logsql/streams", vals(['{service="a"}']), {
          ...V_TIME,
          query: "*",
          limit: "501",
        }),
      ],
      { type: "victorialogs" },
    );
    expect((await discover(x.source, x.http, rq("labels"), sig())).names).toEqual([
      "_msg",
      "service",
    ]);
    expect(
      (
        await discover(
          x.source,
          x.http,
          rq("label-values", { label: "level", match: "service:a" }),
          sig(),
        )
      ).names,
    ).toEqual(["a", "b"]);
    expect((await discover(x.source, x.http, rq("logs"), sig())).names).toEqual(['{service="a"}']);
    x.fake.assertDone();
  });
});

describe("elasticsearch", () => {
  it("field names from _field_caps (no metadata or object parents) and index names from _resolve/index", async () => {
    const x = harness(
      [
        get(
          "/logs-*/_field_caps",
          {
            status: 200,
            bodyJson: {
              indices: ["logs-1"],
              fields: {
                "@timestamp": { date: { type: "date" } },
                message: { text: { type: "text" } },
                "message.keyword": { keyword: { type: "keyword" } },
                _id: { _id: { type: "_id", metadata_field: true } },
                _seq_no: { _seq_no: { type: "_seq_no" } },
                _doc_count: { long: { type: "long" } },
                kubernetes: { object: { type: "object" } },
              },
            },
          },
          { fields: "*", ignore_unavailable: "true", allow_no_indices: "true" },
        ),
        get(
          "/_resolve/index/*",
          {
            status: 200,
            bodyJson: {
              indices: [{ name: "logs-1", attributes: ["open"] }],
              aliases: [{ name: "logs", indices: ["logs-1"] }],
              data_streams: [{ name: "metrics-app" }],
            },
          },
          { expand_wildcards: "open" },
        ),
      ],
      { type: "elasticsearch", flavor: "opensearch" },
    );
    expect(
      (await discover(x.source, x.http, rq("labels", { match: "logs-*" }), sig())).names,
    ).toEqual(["@timestamp", "message", "message.keyword"]);
    expect((await discover(x.source, x.http, rq("logs"), sig())).names).toEqual([
      "logs",
      "logs-1",
      "metrics-app",
    ]);
    x.fake.assertDone();
  });
});

describe("jaeger", () => {
  it("v3: services and operations", async () => {
    const services = { status: 200, bodyJson: { services: ["svc-b", "svc-a"] } };
    const x = harness(
      [
        get("/api/v3/services", services),
        get("/api/v3/services", services),
        get(
          "/api/v3/operations",
          {
            status: 200,
            bodyJson: { operations: [{ name: "GET /x", spanKind: "server" }, { name: "db" }] },
          },
          { service: "svc-a" },
        ),
      ],
      { type: "jaeger" },
    );
    expect((await discover(x.source, x.http, rq("services"), sig())).names).toEqual([
      "svc-a",
      "svc-b",
    ]);
    expect(
      (await discover(x.source, x.http, rq("operations", { service: "svc-a" }), sig())).names,
    ).toEqual(["GET /x", "db"]);
    x.fake.assertDone();
  });

  it("legacy (VictoriaTraces prefix): services and /api/services/<svc>/operations; errors are F_QUERY", async () => {
    const x = harness(
      [
        get("/select/jaeger/api/v3/services", { status: 404, body: "404 page not found" }),
        get("/select/jaeger/api/services", {
          status: 200,
          bodyJson: { data: ["svc-00"], total: 1 },
        }),
        get("/select/jaeger/api/services/svc%2000/operations", {
          status: 200,
          bodyJson: { data: ["op-b", "op-a"] },
        }),
        get("/select/jaeger/api/services/x/operations", {
          status: 200,
          bodyJson: { data: null, errors: [{ code: 500, msg: "storage down" }] },
        }),
      ],
      { type: "jaeger", url: `${URL_BASE}/select/jaeger` },
    );
    expect((await discover(x.source, x.http, rq("services"), sig())).names).toEqual(["svc-00"]);
    expect(
      (await discover(x.source, x.http, rq("operations", { service: "svc 00" }), sig())).names,
    ).toEqual(["op-a", "op-b"]);
    const e = await fails(discover(x.source, x.http, rq("operations", { service: "x" }), sig()));
    expect(e).toMatchObject({ code: "F_QUERY" });
    expect(e.message).toContain("storage down");
    x.fake.assertDone();
  });

  it("a slow backend is F_TIMEOUT (per request, within the 2 x timeoutMs total deadline)", async () => {
    const x = harness(
      [
        get("/api/v3/services", { status: 200, bodyJson: { services: [] }, delayMs: 70 }),
        get("/api/v3/services", { status: 200, bodyJson: { services: [] }, delayMs: 70 }),
      ],
      { type: "jaeger", limits: { timeoutMs: 60 } },
    );
    const e = await fails(discover(x.source, x.http, rq("services"), sig()));
    expect(e.code).toBe("F_TIMEOUT");
  });
});

describe("tempo", () => {
  const tv = (v: string[]) => ({
    status: 200,
    bodyJson: { tagValues: v.map((value) => ({ type: "string", value })), metrics: {} },
  });
  it("services, operations (by service), scoped tag names and tag values", async () => {
    const x = harness(
      [
        get("/api/v2/search/tag/resource.service.name/values", tv(["svc-01", "svc-00"]), {
          ...P_TIME,
          limit: "501",
        }),
        get("/api/v2/search/tag/name/values", tv(["GET /checkout"]), {
          ...P_TIME,
          limit: "501",
          q: '{resource.service.name="svc \\"00\\""}',
        }),
        get(
          "/api/v2/search/tags",
          {
            status: 200,
            bodyJson: {
              scopes: [
                { name: "resource", tags: ["service.name"] },
                { name: "span", tags: ["http.method"] },
                { name: "intrinsic", tags: ["duration", "name"] },
              ],
            },
          },
          { ...P_TIME, limit: "501" },
        ),
        get("/api/v2/search/tag/span.http.method/values", tv(["GET"]), {
          ...P_TIME,
          limit: "501",
          q: "{}",
        }),
      ],
      { type: "tempo" },
    );
    expect((await discover(x.source, x.http, rq("services"), sig())).names).toEqual([
      "svc-00",
      "svc-01",
    ]);
    expect(
      (await discover(x.source, x.http, rq("operations", { service: 'svc "00"' }), sig())).names,
    ).toEqual(["GET /checkout"]);
    expect((await discover(x.source, x.http, rq("labels"), sig())).names).toEqual([
      "duration",
      "name",
      "resource.service.name",
      "span.http.method",
    ]);
    expect(
      (
        await discover(
          x.source,
          x.http,
          rq("label-values", { label: "span.http.method", match: "{}" }),
          sig(),
        )
      ).names,
    ).toEqual(["GET"]);
    x.fake.assertDone();
  });
});

describe("zipkin", () => {
  it("services and span names", async () => {
    const x = harness(
      [
        get("/api/v2/services", { status: 200, bodyJson: ["b", "a"] }),
        get("/api/v2/spans", { status: 200, bodyJson: ["get /x"] }, { serviceName: "a" }),
        get("/api/v2/services", { status: 200, bodyJson: { not: "a list" } }),
      ],
      { type: "zipkin" },
    );
    expect((await discover(x.source, x.http, rq("services"), sig())).names).toEqual(["a", "b"]);
    expect(
      (await discover(x.source, x.http, rq("operations", { service: "a" }), sig())).names,
    ).toEqual(["get /x"]);
    expect((await fails(discover(x.source, x.http, rq("services"), sig()))).code).toBe("F_QUERY");
  });
});

describe("pyroscope", () => {
  const b64 = (u: Uint8Array): string => Buffer.from(u).toString("base64");
  const proto = (u: Uint8Array) => ({
    status: 200,
    headers: { "content-type": "application/proto" },
    bodyBase64: b64(u),
  });
  const post = (
    method: string,
    body: Parameters<typeof protoWrite>[0],
    response: Interaction["response"],
  ): Interaction => ({
    // the fake compares bodies as decoded text: the same (lossy) decoding on both sides
    request: {
      method: "POST",
      path: `/querier.v1.QuerierService/${method}`,
      body: new TextDecoder().decode(protoWrite(body)),
    },
    response,
  });
  const T0 = 1_700_000_000_000n;
  const T1 = 1_700_003_600_000n;
  const at = (field: number, value: bigint) => ({ field, value });
  const fieldsOf = (body: unknown) => {
    const out: Array<[number, string]> = [];
    const r = protoReader(body as Uint8Array);
    for (let f = r.next(); f !== null; f = r.next())
      out.push([
        f.field,
        f.value instanceof Uint8Array ? new TextDecoder().decode(f.value) : String(f.value),
      ]);
    return out;
  };

  it("profile types (ProfileType.ID), label names and label values; matchers and range in the request", async () => {
    const pt = (id: string) => ({
      field: 1,
      value: protoWrite([
        { field: 1, value: id },
        { field: 2, value: "x" },
      ]),
    });
    const x = harness(
      [
        post(
          "ProfileTypes",
          [at(1, T0), at(2, T1)],
          proto(
            protoWrite([
              pt("process_cpu:cpu:nanoseconds:cpu:nanoseconds"),
              pt("memory:alloc_space:bytes:space:bytes"),
            ]),
          ),
        ),
        post(
          "LabelNames",
          [{ field: 1, value: '{env="it"}' }, at(2, T0), at(3, T1)],
          proto(
            protoWrite([
              { field: 1, value: "service_name" },
              { field: 1, value: "__name__" },
            ]),
          ),
        ),
        post(
          "LabelValues",
          [{ field: 1, value: "service_name" }, at(3, T0), at(4, T1)],
          proto(protoWrite([{ field: 1, value: "miraviz-it" }])),
        ),
        post("LabelValues", [{ field: 1, value: "service_name" }, at(3, T0), at(4, T1)], {
          status: 200,
          bodyBase64: b64(new Uint8Array([0x0a, 0x09, 0x41])),
        }),
      ],
      { type: "pyroscope" },
    );
    const rec = recording(x.http);
    expect((await discover(x.source, rec.http, rq("profile-types"), sig())).names).toEqual([
      "memory:alloc_space:bytes:space:bytes",
      "process_cpu:cpu:nanoseconds:cpu:nanoseconds",
    ]);
    expect(
      (await discover(x.source, rec.http, rq("labels", { match: '{env="it"}' }), sig())).names,
    ).toEqual(["__name__", "service_name"]);
    expect(
      (await discover(x.source, rec.http, rq("label-values", { label: "service_name" }), sig()))
        .names,
    ).toEqual(["miraviz-it"]);
    expect(fieldsOf(rec.reqs[0]?.body)).toEqual([
      [1, "1700000000000"],
      [2, "1700003600000"],
    ]);
    expect(fieldsOf(rec.reqs[1]?.body)).toEqual([
      [1, '{env="it"}'],
      [2, "1700000000000"],
      [3, "1700003600000"],
    ]);
    expect(fieldsOf(rec.reqs[2]?.body)).toEqual([
      [1, "service_name"],
      [3, "1700000000000"],
      [4, "1700003600000"],
    ]);
    expect(rec.reqs[0]?.headers?.["content-type"]).toBe("application/proto");
    // a malformed protobuf answer is F_QUERY
    const e = await fails(
      discover(x.source, rec.http, rq("label-values", { label: "service_name" }), sig()),
    );
    expect(e.code).toBe("F_QUERY");
    x.fake.assertDone();
  });
});

describe("review fixes (Q01-Q08)", () => {
  it("Q01: victorialogs label-values refuses fields that hold log content", () => {
    for (const f of ["_msg", "_time", "_stream", "_stream_id"]) {
      expect(checkDiscoverRequest("victorialogs", rq("label-values", { label: f }))).toMatch(
        /holds log content/,
      );
    }
    expect(
      checkDiscoverRequest("victorialogs", rq("label-values", { label: "level" })),
    ).toBeUndefined();
  });

  it("Q04/Q06/Q08: dot segments, bidi and invisible characters, and out-of-range times are refused", () => {
    expect(checkDiscoverRequest("tempo", rq("label-values", { label: ".." }))).toMatch(
      /not be \. or \.\./,
    );
    expect(checkDiscoverRequest("elasticsearch", rq("labels", { match: "." }))).toMatch(/not be/);
    expect(checkDiscoverRequest("jaeger", rq("operations", { service: ".." }))).toMatch(/not be/);
    expect(checkDiscoverRequest("jaeger", rq("operations", { service: "a\u202eb" }))).toMatch(
      /control/,
    );
    expect(checkDiscoverRequest("zipkin", rq("operations", { service: "a\u200bb" }))).toMatch(
      /control/,
    );
    expect(
      checkDiscoverRequest("victorialogs", rq("labels", { range: { fromMs: 0, toMs: 9e15 } })),
    ).toMatch(/before --to/);
  });

  it("Q02: the Jaeger API detection is held to the discovery byte cap too", async () => {
    const x = harness(
      [
        get("/api/v3/services", {
          status: 200,
          bodyRepeat: { text: "x".repeat(1024), count: 8193 },
        }),
      ],
      { type: "jaeger" },
    );
    const e = await fails(discover(x.source, x.http, rq("services"), sig()));
    expect(e.code).toBe("F_LIMIT");
    expect(e.message).toContain("8388608 bytes");
  });

  it("Q03: limit + 1 raw names flag truncated (D-189: names are exact, nothing merges)", async () => {
    const x = harness(
      [
        get(
          "/api/v1/label/job/values",
          { status: 200, bodyJson: { status: "success", data: ["a", "a\u0001", "b"] } },
          { ...P_TIME, limit: "3" },
        ),
      ],
      { type: "prometheus" },
    );
    const r = await discover(
      x.source,
      x.http,
      rq("label-values", { label: "job", limit: 2 }),
      sig(),
    );
    expect(r).toEqual({ names: ["a", "a\u0001"], truncated: true }); // exact names (D-189)
    const y = harness(
      [
        get(
          "/select/logsql/streams",
          { status: 200, bodyJson: { values: [{ value: "s" }, { value: "s\u200b" }] } },
          { ...V_TIME, query: "*", limit: "2" },
        ),
      ],
      { type: "victorialogs" },
    );
    expect(await discover(y.source, y.http, rq("logs", { limit: 1 }), sig())).toEqual({
      names: ["s"],
      truncated: true,
    });
  });

  it("Q07: a __proto__ field name in field_caps is plain data", async () => {
    const x = harness(
      [
        get(
          "/*/_field_caps",
          {
            status: 200,
            body: '{"fields":{"__proto__":{"keyword":{"type":"keyword"}},"constructor":{"text":{"type":"text"}}}}',
          },
          { fields: "*", ignore_unavailable: "true", allow_no_indices: "true" },
        ),
      ],
      { type: "elasticsearch" },
    );
    const r = await discover(x.source, x.http, rq("labels"), sig());
    // `__proto__` is skipped by the leading-underscore rule, as data; nothing reaches a prototype.
    expect(r.names).toEqual(["constructor"]);
    expect(({} as Record<string, unknown>)["type"]).toBeUndefined();
  });
});

describe("pprof-http and discoverSource", () => {
  it("pprof-http lists the fixed profile names without any request", async () => {
    const x = harness([], { type: "pprof-http" });
    expect((await discover(x.source, x.http, rq("profile-types"), sig())).names).toEqual([
      "allocs",
      "block",
      "cpu",
      "goroutine",
      "heap",
      "mutex",
    ]);
    x.fake.assertDone();
  });

  it("an invalid request is F_QUERY before any request", async () => {
    const x = harness([], { type: "prometheus" });
    const e = await fails(discover(x.source, x.http, rq("services"), sig()));
    expect(e.code).toBe("F_QUERY");
    x.fake.assertDone();
  });

  it("discoverSource resolves the source with the D-140 rules (plain http + auth is E_SOURCES_CONFIG)", async () => {
    const fake = createFakeFetch({ interactions: [] });
    const http = createSharedHttp({ fetch: fake.fetch });
    const config = {
      sources: {
        p: {
          type: "prometheus",
          url: "http://prom.test",
          auth: { type: "bearer", tokenEnv: "MIRAVIZ_T" },
        },
        q: {
          type: "prometheus",
          url: "https://prom.test",
          auth: { type: "bearer", tokenEnv: "GITHUB_TOKEN" },
        },
      },
    } as never;
    await expect(
      discoverSource({ config, env: { MIRAVIZ_T: "x" }, http }, "p", rq("metrics"), sig()),
    ).rejects.toMatchObject({
      diagnostics: [{ code: "E_SOURCES_CONFIG" }],
    });
    await expect(
      discoverSource({ config, env: {}, http }, "q", rq("metrics"), sig()),
    ).rejects.toMatchObject({
      diagnostics: [{ code: "E_SOURCES_CONFIG" }],
    });
    const e = await fails(discoverSource({ config, env: {}, http }, "nope", rq("metrics"), sig()));
    expect(e.code).toBe("F_QUERY");
    fake.assertDone();
  });
});
