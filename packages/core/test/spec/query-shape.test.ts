import { describe, expect, it } from "vitest";
import type { ConnectorType } from "../../src/contracts/index.js";
import { checkQueryShape, isQueryOf } from "../../src/spec/index.js";

const TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
const long = (n: number): string => "x".repeat(n);
const es = (over: Record<string, unknown> = {}) => ({
  index: "logs-*,app-*",
  query: { match_all: {} },
  timeField: "@timestamp",
  fields: { message: "message", level: "level", labels: ["host", "env"] },
  ...over,
});

const without = (o: Record<string, unknown>, key: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

const valid: Array<[ConnectorType, unknown]> = [
  ["prometheus", { expr: "up" }],
  ["prometheus", { expr: long(4096) }],
  ["loki", { expr: '{app="x"}' }],
  ["loki", { expr: "x", limit: 100000 }],
  ["victorialogs", { expr: "error", limit: 1 }],
  ["elasticsearch", es()],
  ["elasticsearch", es({ index: "_all" })],
  ["elasticsearch", es({ index: "logs-2026.12:a+b" })],
  ["elasticsearch", es({ fields: { message: "m" } })],
  ["jaeger", { traceId: TRACE_ID }],
  ["jaeger", { traceId: "ABCDEF0123456789" }],
  ["jaeger", { service: "api", limit: 20 }],
  [
    "jaeger",
    { service: "api", operation: "GET /", tags: { env: "prod" }, minDuration: "5ms", limit: 100 },
  ],
  ["tempo", { traceId: TRACE_ID }],
  ["tempo", { traceql: '{ resource.service.name = "api" }', limit: 20 }],
  ["zipkin", { traceId: "0123456789abcdef" }],
  ["zipkin", { serviceName: "api", limit: 5 }],
  ["zipkin", { serviceName: "api", spanName: "get", limit: 5 }],
  ["pyroscope", { query: 'process_cpu:cpu:nanoseconds:cpu:nanoseconds{service_name="x"}' }],
  ["pprof-http", { profile: "heap" }],
  ["pprof-http", { profile: "cpu", seconds: 30 }],
];

type Bad = [ConnectorType, string, unknown, string, string];
const invalid: Bad[] = [
  ["prometheus", "missing expr", {}, "", 'missing required field "expr"'],
  ["prometheus", "empty expr", { expr: "" }, "/expr", "must not be empty"],
  ["prometheus", "long expr", { expr: long(4097) }, "/expr", "must be ≤ 4096 chars"],
  ["prometheus", "wrong type", { expr: 5 }, "/expr", "must be string"],
  ["prometheus", "extra field", { expr: "up", limit: 5 }, "/limit", 'unknown field "limit"'],
  ["prometheus", "not an object", "up", "", "must be object"],
  ["prometheus", "array", [], "", "must be object"],
  ["loki", "limit 0", { expr: "x", limit: 0 }, "/limit", "must be ≥ 1"],
  ["loki", "limit too big", { expr: "x", limit: 100001 }, "/limit", "must be ≤ 100000"],
  ["loki", "limit fractional", { expr: "x", limit: 1.5 }, "/limit", "must be integer"],
  ["loki", "typo", { expr: "x", limt: 5 }, "/limt", 'did you mean "limit"?'],
  ["victorialogs", "missing expr", { limit: 5 }, "", 'missing required field "expr"'],
  ["victorialogs", "limit type", { expr: "x", limit: "5" }, "/limit", "must be integer"],
  ["elasticsearch", "no index", without(es(), "index"), "", 'missing required field "index"'],
  [
    "elasticsearch",
    "index leading underscore",
    es({ index: "_data" }),
    "/index",
    "an index name or pattern",
  ],
  ["elasticsearch", "index slash", es({ index: "a/b" }), "/index", "an index name or pattern"],
  [
    "elasticsearch",
    "index question mark",
    es({ index: "a?" }),
    "/index",
    "an index name or pattern",
  ],
  ["elasticsearch", "index hash", es({ index: "a#b" }), "/index", "an index name or pattern"],
  ["elasticsearch", "index empty", es({ index: "" }), "/index", "an index name or pattern"],
  [
    "elasticsearch",
    "index too long",
    es({ index: long(257) }),
    "/index",
    "an index name or pattern",
  ],
  ["elasticsearch", "query not object", es({ query: "x" }), "/query", "must be object"],
  [
    "elasticsearch",
    "no timeField",
    without(es(), "timeField"),
    "",
    'missing required field "timeField"',
  ],
  ["elasticsearch", "timeField empty", es({ timeField: "" }), "/timeField", "must not be empty"],
  ["elasticsearch", "no fields", without(es(), "fields"), "", 'missing required field "fields"'],
  [
    "elasticsearch",
    "no fields.message",
    es({ fields: {} }),
    "/fields",
    'missing required field "message"',
  ],
  [
    "elasticsearch",
    "fields.message long",
    es({ fields: { message: long(129) } }),
    "/fields/message",
    "must be ≤ 128 chars",
  ],
  [
    "elasticsearch",
    "fields.labels over 20",
    es({ fields: { message: "m", labels: Array.from({ length: 21 }, (_, i) => `l${i}`) } }),
    "/fields/labels",
    "must have ≤ 20 items",
  ],
  [
    "elasticsearch",
    "fields.labels duplicate",
    es({ fields: { message: "m", labels: ["a", "a"] } }),
    "/fields/labels",
    "must not contain duplicates",
  ],
  [
    "elasticsearch",
    "fields.labels item empty",
    es({ fields: { message: "m", labels: [""] } }),
    "/fields/labels/0",
    "must not be empty",
  ],
  [
    "elasticsearch",
    "fields extra",
    es({ fields: { message: "m", mesage: "x" } }),
    "/fields/mesage",
    'did you mean "message"?',
  ],
  ["elasticsearch", "extra field", es({ size: 5 }), "/size", 'unknown field "size"'],
  [
    "elasticsearch",
    "dsl over 16 KiB",
    es({ query: { a: long(16400) } }),
    "/query",
    "must be ≤ 16384 bytes",
  ],
  [
    "elasticsearch",
    "dsl too deep",
    es({ query: JSON.parse(`${'{"a":'.repeat(33)}1${"}".repeat(33)}`) }),
    "/query",
    "deeper than 32",
  ],
  // Q03: Jaeger, Tempo and Zipkin pick the branch by `traceId`
  [
    "jaeger",
    "traceId too short",
    { traceId: "abc" },
    "/traceId",
    "16 to 32 hexadecimal characters",
  ],
  [
    "jaeger",
    "traceId not hex",
    { traceId: "g".repeat(32) },
    "/traceId",
    "16 to 32 hexadecimal characters",
  ],
  [
    "jaeger",
    "traceId too long",
    { traceId: "a".repeat(33) },
    "/traceId",
    "16 to 32 hexadecimal characters",
  ],
  [
    "jaeger",
    "traceId plus search fields",
    { traceId: TRACE_ID, service: "api" },
    "/service",
    'unknown field "service"',
  ],
  ["jaeger", "search without service", { limit: 5 }, "", 'missing required field "service"'],
  ["jaeger", "search without limit", { service: "api" }, "", 'missing required field "limit"'],
  ["jaeger", "limit 101", { service: "api", limit: 101 }, "/limit", "must be ≤ 100"],
  [
    "jaeger",
    "minDuration bad",
    { service: "api", limit: 1, minDuration: "1.5s" },
    "/minDuration",
    "a duration",
  ],
  [
    "jaeger",
    "tags value long",
    { service: "api", limit: 1, tags: { a: long(257) } },
    "/tags/a",
    "must be ≤ 256 chars",
  ],
  [
    "jaeger",
    "tags over 20",
    {
      service: "api",
      limit: 1,
      tags: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`t${i}`, "v"])),
    },
    "/tags",
    "must have ≤ 20 entries",
  ],
  ["jaeger", "empty object", {}, "", 'missing required field "service"'],
  [
    "jaeger",
    "typo",
    { service: "api", limit: 1, operaton: "x" },
    "/operaton",
    'did you mean "operation"?',
  ],
  ["tempo", "traceId bad", { traceId: "zz" }, "/traceId", "16 to 32 hexadecimal characters"],
  [
    "tempo",
    "traceId plus traceql",
    { traceId: TRACE_ID, traceql: "{}" },
    "/traceql",
    'unknown field "traceql"',
  ],
  ["tempo", "traceql without limit", { traceql: "{}" }, "", 'missing required field "limit"'],
  ["tempo", "limit 0", { traceql: "{}", limit: 0 }, "/limit", "must be ≥ 1"],
  ["tempo", "traceql empty", { traceql: "", limit: 5 }, "/traceql", "must not be empty"],
  ["tempo", "empty object", {}, "", 'missing required field "traceql"'],
  ["zipkin", "traceId bad", { traceId: "12345" }, "/traceId", "16 to 32 hexadecimal characters"],
  [
    "zipkin",
    "traceId plus serviceName",
    { traceId: TRACE_ID, serviceName: "a" },
    "/serviceName",
    'unknown field "serviceName"',
  ],
  [
    "zipkin",
    "search without serviceName",
    { limit: 5 },
    "",
    'missing required field "serviceName"',
  ],
  ["zipkin", "limit 101", { serviceName: "a", limit: 101 }, "/limit", "must be ≤ 100"],
  [
    "zipkin",
    "spanName long",
    { serviceName: "a", spanName: long(257), limit: 1 },
    "/spanName",
    "must be ≤ 256 chars",
  ],
  ["pyroscope", "missing query", {}, "", 'missing required field "query"'],
  ["pyroscope", "query empty", { query: "" }, "/query", "must not be empty"],
  ["pyroscope", "extra", { query: "x", from: 1 }, "/from", 'unknown field "from"'],
  ["pprof-http", "no profile", {}, "", 'missing required field "profile"'],
  ["pprof-http", "bad profile", { profile: "heep" }, "/profile", 'did you mean "heap"?'],
  ["pprof-http", "seconds 0", { profile: "cpu", seconds: 0 }, "/seconds", "must be ≥ 1"],
  ["pprof-http", "seconds 61", { profile: "cpu", seconds: 61 }, "/seconds", "must be ≤ 60"],
  [
    "pprof-http",
    "seconds fractional",
    { profile: "cpu", seconds: 1.5 },
    "/seconds",
    "must be integer",
  ],
  ["pprof-http", "extra", { profile: "heap", debug: 1 }, "/debug", 'unknown field "debug"'],
];

describe("checkQueryShape", () => {
  it.each(valid)("accepts a valid %s query %j", (type, query) => {
    expect(checkQueryShape(type, query)).toEqual([]);
    expect(isQueryOf(type, query)).toBe(true);
  });

  it.each(invalid)("%s: %s", (type, _name, query, pointer, detail) => {
    const issues = checkQueryShape(type, query);
    expect(
      issues.find((i) => i.pointer === pointer && i.message.includes(detail)),
      JSON.stringify(issues),
    ).toBeDefined();
    expect(isQueryOf(type, query)).toBe(false);
  });

  it("does not accept another connector's shape", () => {
    expect(isQueryOf("loki", { traceql: "{}", limit: 5 })).toBe(false);
    expect(isQueryOf("prometheus", { profile: "heap" })).toBe(false);
  });

  it("reports only the errors of the selected trace branch", () => {
    expect(
      checkQueryShape("jaeger", { traceId: TRACE_ID, service: "api", limit: 5 }).map(
        (i) => i.pointer,
      ),
    ).toEqual(["/limit", "/service"]);
    expect(checkQueryShape("jaeger", { service: "api" }).map((i) => i.message)).toEqual([
      'missing required field "limit"',
    ]);
  });

  it("is sorted and repeatable", () => {
    const q = { expr: 1, b: 1, a: 1 };
    const a = checkQueryShape("prometheus", q);
    expect(a.map((i) => i.pointer)).toEqual(["/a", "/b", "/expr"]);
    expect(checkQueryShape("prometheus", q)).toEqual(a);
  });

  it("rejects an unknown connector type", () => {
    const issues = checkQueryShape("graphite" as ConnectorType, {});
    expect(issues).toHaveLength(1);
    expect(issues[0]!.pointer).toBe("");
  });

  it("narrows with isQueryOf", () => {
    const q: unknown = { profile: "cpu", seconds: 5 };
    if (isQueryOf("pprof-http", q)) expect(q.profile).toBe("cpu");
    else throw new Error("expected a pprof query");
  });
});

describe("checkQueryShape: review fixes", () => {
  const minimal: Array<[ConnectorType, unknown]> = [
    ["prometheus", { expr: "up" }],
    ["loki", { expr: "x" }],
    ["victorialogs", { expr: "x" }],
    ["elasticsearch", es()],
    ["jaeger", { traceId: TRACE_ID }],
    ["tempo", { traceId: TRACE_ID }],
    ["zipkin", { traceId: "0123456789abcdef" }],
    ["pyroscope", { query: "x{}" }],
    ["pprof-http", { profile: "cpu" }],
  ];
  it.each(minimal)(
    "resolves the query/%s definition (accepts valid, rejects unknown field)",
    (t, q) => {
      expect(checkQueryShape(t, q)).toEqual([]);
      const bad = checkQueryShape(t, { ...(q as object), zzz: 1 });
      expect(bad.some((i) => i.pointer === "/zzz")).toBe(true);
    },
  );

  it("allows seconds only with profile cpu", () => {
    expect(checkQueryShape("pprof-http", { profile: "cpu", seconds: 10 })).toEqual([]);
    for (const profile of ["heap", "allocs", "goroutine", "mutex", "block"]) {
      const issues = checkQueryShape("pprof-http", { profile, seconds: 10 });
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({ pointer: "/seconds" });
      expect(issues[0]!.message).toMatch(/cpu/);
    }
  });

  it("enforces the elasticsearch size and depth limits at the boundary", () => {
    const pad = (n: number) => ({ a: "x".repeat(n) });
    const overhead = JSON.stringify(pad(0)).length;
    expect(checkQueryShape("elasticsearch", es({ query: pad(16384 - overhead) }))).toEqual([]);
    expect(checkQueryShape("elasticsearch", es({ query: pad(16384 - overhead + 1) }))).toHaveLength(
      1,
    );
    const nest = (d: number): unknown => (d === 0 ? {} : { a: nest(d - 1) });
    expect(checkQueryShape("elasticsearch", es({ query: nest(31) }))).toEqual([]);
    expect(checkQueryShape("elasticsearch", es({ query: nest(33) }))).toHaveLength(1);
  });
});
