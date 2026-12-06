import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseSpec } from "../../src/spec/index.js";
import { find, mutated, parse, validSpec } from "./helpers.js";
import type { Json } from "./helpers.js";

const EXAMPLE = `{
  "version": "1",
  "title": "Service health",
  "ask": "p95 latency and 5xx rate per service over the last 6h",
  "time": { "from": "now-6h", "to": "now" },
  "data": {
    "latency": { "source": "prom-prod",
                 "query": { "expr": "sum by (service, le) (rate(http_request_duration_seconds_bucket[5m]))" } },
    "archive": { "file": "latency.json" }
  },
  "layout": { "columns": 2 },
  "theme": "light",
  "panels": [
    { "id": "p95-by-service", "title": "p95 latency", "intent": "trend", "data": "latency",
      "transform": [ { "op": "histogram_quantile", "q": 0.95, "by": ["service"] },
                     { "op": "topk", "k": 10, "by": "max" } ],
      "chart": "line", "encoding": { "y": { "unit": "seconds", "scale": "linear" }, "color": "service" },
      "rationale": "Histogram metric; per-service trend → p95 line, top 10 services." }
  ]
}`;

describe("parseSpec: valid input", () => {
  it("accepts the contracts §3.9 example", () => {
    const r = parseSpec(EXAMPLE, "spec.json");
    expect(r.diagnostics).toEqual([]);
    expect(r.spec?.panels[0]?.id).toBe("p95-by-service");
  });

  it("accepts a minimal spec, a data list of 1-4 ids and every transform op", () => {
    const s = validSpec();
    s.$schema = "https://example.test/x";
    s.data.b = { file: "b.json", metricType: "counter" };
    s.panels[0].data = ["latency", "archive"];
    s.panels[0].transform = [
      { op: "rate" },
      { op: "increase" },
      { op: "sum", by: [] },
      { op: "avg", by: ["service"] },
      { op: "min", by: ["a_b.c:d-e"] },
      { op: "max", by: [] },
      { op: "histogram_quantile", q: 0.5 },
      { op: "percentile", q: 0, by: ["x"], step: "5m" },
    ];
    expect(parse(s)).toEqual([]);
    const t = validSpec();
    t.panels[0].transform = [
      { op: "topk", k: 1, by: "last" },
      { op: "bottomk", k: 100, by: "avg" },
      { op: "filter", label: "a", operator: "=~", value: "x.*" },
      { op: "window", start: "2026-12-06T10:00Z", end: "2026-12-06T11:00:00.123456789+01:00" },
      { op: "resample", step: "30s" },
      { op: "count_over_time" },
      { op: "count_over_time", step: "1h", by: ["level"] },
    ];
    expect(parse(t)).toEqual([]);
    t.panels[0].transform = [
      { op: "group_by_level", step: "1m" },
      { op: "group_by_level" },
      { op: "bucketize", buckets: 20, scale: "log" },
      { op: "bucketize" },
    ];
    expect(parse(t)).toEqual([]);
    const u = validSpec();
    u.panels[0].transform = [
      { op: "self_time" },
      { op: "total_time" },
      { op: "diff", baseline: "archive" },
    ];
    u.panels[0].intent = "flame";
    expect(parse(u)).toEqual([]);
  });

  it("accepts the panel rules when they are met", () => {
    const dual = validSpec();
    dual.panels[0].chart = "line-dual-axis";
    dual.panels[0].data = ["latency", "archive"];
    dual.panels[0].encoding = { y: { unit: "s" }, y2: { unit: "bytes", scale: "log" } };
    expect(parse(dual)).toEqual([]);
    const sc = validSpec();
    Object.assign(sc.panels[0], {
      intent: "correlation",
      chart: "scatter",
      data: ["latency", "archive"],
    });
    sc.panels[0].encoding = { x: { unit: "s" } };
    expect(parse(sc)).toEqual([]);
    const flame = validSpec();
    Object.assign(flame.panels[0], { intent: "flame", chart: "flamegraph", data: ["latency"] });
    expect(parse(flame)).toEqual([]);
  });
});

describe("parseSpec: E_SPEC_PARSE", () => {
  it("rejects a duplicate key with its line:column", () => {
    const r = parseSpec('{\n  "version": "1",\n  "version": "1"\n}', "s.json");
    expect(r.spec).toBeUndefined();
    expect(r.diagnostics).toHaveLength(1);
    expect(r.diagnostics[0]).toMatchObject({
      code: "E_SPEC_PARSE",
      severity: "error",
      pointer: "",
      message: 'duplicate key "version" at 3:3',
      suggestion: "remove one of the duplicate keys",
      file: "s.json",
    });
  });

  it("finds a nested duplicate key and reports every one", () => {
    const r = parseSpec(
      '{"data":{"a":{"file":"x","file":"y"},"a":{}},"data2":1,"data2":2}',
      "s.json",
    );
    expect(r.diagnostics.map((d) => d.message)).toEqual([
      'duplicate key "a" at 1:38',
      'duplicate key "data2" at 1:56',
      'duplicate key "file" at 1:26',
    ]);
    expect(r.diagnostics.every((d) => d.code === "E_SPEC_PARSE")).toBe(true);
  });

  it.each([
    ["", "unexpected end of input at 1:1"],
    ["{", "unexpected end of input at 1:2"],
    ['{"a":1,}', 'unexpected token "}" at 1:8'],
    ["{'a':1}", 'unexpected token "\'" at 1:2'],
    ['{"a":01}', 'unexpected token "1" at 1:7'],
    ['{"a":"x}', "unterminated string at 1:6"],
    ['{"a":"\\q"}', "invalid escape sequence at 1:7"],
    ["{}\n x", 'unexpected token "x" at 2:2'],
  ])("rejects invalid JSON %j", (text, detail) => {
    const r = parseSpec(text, "s.json");
    expect(r.diagnostics).toHaveLength(1);
    expect(r.diagnostics[0]).toMatchObject({
      code: "E_SPEC_PARSE",
      pointer: "",
      message: `spec is not valid JSON: ${detail}`,
      suggestion: "fix the JSON syntax",
    });
  });

  it("keeps a __proto__ key as data instead of polluting", () => {
    const r = parseSpec('{"__proto__": {"x": 1}}', "s.json");
    expect(
      r.diagnostics.some((d) => d.code === "E_UNKNOWN_FIELD" && d.pointer === "/__proto__"),
    ).toBe(true);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it("does not run the schema when the JSON is invalid", () => {
    expect(parseSpec('{"x": ', "s.json").diagnostics.map((d) => d.code)).toEqual(["E_SPEC_PARSE"]);
  });
});

describe("parseSpec: E_UNKNOWN_FIELD", () => {
  it.each<[string, (s: Json) => void, string, string]>([
    ["top level", (s) => (s.titel = "x"), "/titel", 'did you mean "title"?'],
    ["time", (s) => (s.time.fromm = "now"), "/time/fromm", 'did you mean "from"?'],
    ["layout", (s) => (s.layout = { colums: 2 }), "/layout/colums", 'did you mean "columns"?'],
    ["file entry", (s) => (s.data.archive.fil = "x"), "/data/archive/fil", 'did you mean "file"?'],
    [
      "source entry",
      (s) => (s.data.latency.querry = {}),
      "/data/latency/querry",
      'did you mean "query"?',
    ],
    ["panel", (s) => (s.panels[0].titl = "x"), "/panels/0/titl", 'did you mean "title"?'],
    [
      "encoding",
      (s) => (s.panels[0].encoding = { colour: "x" }),
      "/panels/0/encoding/colour",
      'did you mean "color"?',
    ],
    [
      "axis encoding",
      (s) => (s.panels[0].encoding = { y: { unitt: "s" } }),
      "/panels/0/encoding/y/unitt",
      'did you mean "unit"?',
    ],
    [
      "transform",
      (s) => (s.panels[0].transform = [{ op: "topk", k: 3, by: "max", extra: 1 }]),
      "/panels/0/transform/0/extra",
      "allowed: op, k, by",
    ],
    [
      "transform field typo",
      (s) => (s.panels[0].transform = [{ op: "resample", stepp: "1m" }]),
      "/panels/0/transform/0/stepp",
      'did you mean "step"?',
    ],
    ["no near name lists the allowed ones", (s) => (s.zzzzzzzz = 1), "/zzzzzzzz", "allowed: "],
  ])("%s", (_name, edit, pointer, suggestion) => {
    const d = find(mutated(edit), "E_UNKNOWN_FIELD", pointer);
    expect(d).toBeDefined();
    expect(d!.message).toMatch(/^unknown field "/);
    expect(d!.suggestion).toContain(suggestion);
  });

  it("allowed list for the top level", () => {
    const d = find(
      mutated((s) => (s.zzzzzzzz = 1)),
      "E_UNKNOWN_FIELD",
      "/zzzzzzzz",
    );
    expect(d!.suggestion).toBe(
      "allowed: $schema, version, title, ask, time, data, layout, theme, panels",
    );
  });

  it("escapes pointer tokens", () => {
    const d = find(
      mutated((s) => (s["a/b~c"] = 1)),
      "E_UNKNOWN_FIELD",
      "/a~1b~0c",
    );
    expect(d).toBeDefined();
  });
});

describe("parseSpec: data entries pick the branch by key presence", () => {
  it("{file, source} yields the source branch errors only", () => {
    const d = mutated((s) => (s.data.a = { file: "x.json", source: "prom" }));
    expect(d.map((x) => [x.code, x.pointer])).toEqual([
      ["E_SCHEMA", "/data/a"],
      ["E_UNKNOWN_FIELD", "/data/a/file"],
    ]);
    expect(d[0]!.message).toBe('/data/a: missing required field "query"');
  });

  it("{} yields E_SCHEMA for the missing file", () => {
    const d = mutated((s) => (s.data.a = {}));
    expect(d.map((x) => [x.code, x.pointer, x.message])).toEqual([
      ["E_SCHEMA", "/data/a", '/data/a: missing required field "file"'],
    ]);
  });

  it("a source entry with only unknown keys is judged as a file entry", () => {
    const d = mutated((s) => (s.data.a = { path: "x" }));
    expect(d.map((x) => x.code)).toEqual(["E_SCHEMA", "E_UNKNOWN_FIELD"]);
  });

  it("a non-object entry is a type error", () => {
    const d = mutated((s) => (s.data.a = 5));
    expect(d.map((x) => [x.code, x.pointer, x.message])).toEqual([
      ["E_SCHEMA", "/data/a", "/data/a: must be object"],
    ]);
  });
});

type SchemaCase = [
  name: string,
  edit: (s: Json) => void,
  pointer: string,
  detail: string,
  suggestion?: string,
];
const prefix = (pointer: string, detail: string): string => `${pointer || "(root)"}: ${detail}`;

describe("parseSpec: E_SCHEMA", () => {
  const long = (n: number): string => "x".repeat(n);
  const cases: SchemaCase[] = [
    // top level
    ["version missing", (s) => delete s.version, "", 'missing required field "version"'],
    ["version wrong", (s) => (s.version = "2"), "/version", 'must be "1"'],
    ["title missing", (s) => delete s.title, "", 'missing required field "title"'],
    ["title empty", (s) => (s.title = ""), "/title", "must not be empty"],
    ["title long", (s) => (s.title = long(121)), "/title", "must be ≤ 120 chars"],
    [
      "title control char",
      (s) => (s.title = "a\u0007b"),
      "/title",
      "must be plain text without control characters",
    ],
    ["title type", (s) => (s.title = 5), "/title", "must be string"],
    ["ask missing", (s) => delete s.ask, "", 'missing required field "ask"'],
    ["ask empty", (s) => (s.ask = ""), "/ask", "must not be empty"],
    ["ask long", (s) => (s.ask = long(501)), "/ask", "must be ≤ 500 chars"],
    ["$schema long", (s) => (s.$schema = long(257)), "/$schema", "must be ≤ 256 chars"],
    ["data missing", (s) => delete s.data, "", 'missing required field "data"'],
    ["data empty", (s) => (s.data = {}), "/data", "must not be empty"],
    [
      "data over 16",
      (s) =>
        (s.data = Object.fromEntries(
          Array.from({ length: 17 }, (_, i) => [
            `d${i}`.replace(/\d/g, (c) => "abcdefghij"[+c]!),
            { file: "x" },
          ]),
        )),
      "/data",
      "must have ≤ 16 entries",
    ],
    [
      "data key not kebab",
      (s) => (s.data.Bad_Id = { file: "x" }),
      "/data/Bad_Id",
      'key "Bad_Id" must be a kebab-case id',
    ],
    [
      "data key too long",
      (s) => (s.data[long(49)] = { file: "x" }),
      `/data/${"x".repeat(49)}`,
      "must be a kebab-case id",
    ],
    ["panels missing", (s) => delete s.panels, "", 'missing required field "panels"'],
    ["panels empty", (s) => (s.panels = []), "/panels", "must not be empty"],
    [
      "panels over 12",
      (s) =>
        (s.panels = Array.from({ length: 13 }, (_, i) => ({
          ...s.panels[0],
          id: `p${"abcdefghijklm"[i]}`,
        }))),
      "/panels",
      "must have ≤ 12 items",
    ],
    ["panels type", (s) => (s.panels = {}), "/panels", "must be array"],
    [
      "theme",
      (s) => (s.theme = "ligth"),
      "/theme",
      'must be one of "light", "dark"',
      'did you mean "light"?',
    ],
    [
      "layout columns",
      (s) => (s.layout = { columns: 5 }),
      "/layout/columns",
      "must be one of 1, 2, 3, 4",
    ],
    [
      "layout columns type",
      (s) => (s.layout = { columns: "2" }),
      "/layout/columns",
      "must be one of 1, 2, 3, 4",
    ],
    // time
    [
      "time from missing",
      (s) => (s.time = { to: "now" }),
      "/time",
      'missing required field "from"',
    ],
    ["time to missing", (s) => (s.time = { from: "now" }), "/time", 'missing required field "to"'],
    [
      "time bad expr",
      (s) => (s.time.from = "yesterday"),
      "/time/from",
      'must be "now", "now-<duration>" or an ISO 8601 time with a timezone',
    ],
    ["time iso without tz", (s) => (s.time.to = "2026-12-06T10:00:00"), "/time/to", "must be"],
    ["time bad duration", (s) => (s.time.from = "now-1.5h"), "/time/from", "must be"],
    ["time step bad", (s) => (s.time.step = "5 minutes"), "/time/step", "a duration with one unit"],
    ["time step zero", (s) => (s.time.step = "0s"), "/time/step", "a duration with one unit"],
    // data entries
    ["file empty", (s) => (s.data.archive.file = ""), "/data/archive/file", "must not be empty"],
    [
      "file long",
      (s) => (s.data.archive.file = long(1025)),
      "/data/archive/file",
      "must be ≤ 1024 chars",
    ],
    [
      "metricType",
      (s) => (s.data.archive.metricType = "gage"),
      "/data/archive/metricType",
      "must be one of",
      'did you mean "gauge"?',
    ],
    [
      "source bad",
      (s) => (s.data.latency.source = "Prom_Prod"),
      "/data/latency/source",
      "kebab-case id",
    ],
    [
      "source query missing",
      (s) => delete s.data.latency.query,
      "/data/latency",
      'missing required field "query"',
    ],
    ["query type", (s) => (s.data.latency.query = "up"), "/data/latency/query", "must be object"],
    [
      "query over 8 props",
      (s) => (s.data.latency.query = Object.fromEntries("abcdefghi".split("").map((k) => [k, 1]))),
      "/data/latency/query",
      "must have ≤ 8 entries",
    ],
    // panels
    ["panel type", (s) => (s.panels[0] = 5), "/panels/0", "must be object"],
    ["panel id missing", (s) => delete s.panels[0].id, "/panels/0", 'missing required field "id"'],
    ["panel id bad", (s) => (s.panels[0].id = "P95"), "/panels/0/id", "kebab-case id"],
    ["panel id long", (s) => (s.panels[0].id = long(49)), "/panels/0/id", "must be ≤ 48 chars"],
    [
      "panel title missing",
      (s) => delete s.panels[0].title,
      "/panels/0",
      'missing required field "title"',
    ],
    [
      "panel title long",
      (s) => (s.panels[0].title = long(81)),
      "/panels/0/title",
      "must be ≤ 80 chars",
    ],
    ["panel title empty", (s) => (s.panels[0].title = ""), "/panels/0/title", "must not be empty"],
    [
      "intent missing",
      (s) => delete s.panels[0].intent,
      "/panels/0",
      'missing required field "intent"',
    ],
    [
      "intent typo",
      (s) => (s.panels[0].intent = "trned"),
      "/panels/0/intent",
      "must be one of",
      'did you mean "trend"?',
    ],
    [
      "chart missing",
      (s) => delete s.panels[0].chart,
      "/panels/0",
      'missing required field "chart"',
    ],
    [
      "chart typo",
      (s) => (s.panels[0].chart = "lien"),
      "/panels/0/chart",
      "must be one of",
      'did you mean "line"?',
    ],
    [
      "rationale missing",
      (s) => delete s.panels[0].rationale,
      "/panels/0",
      'missing required field "rationale"',
    ],
    [
      "rationale long",
      (s) => (s.panels[0].rationale = long(201)),
      "/panels/0/rationale",
      "must be ≤ 200 chars",
    ],
    [
      "data missing (panel)",
      (s) => delete s.panels[0].data,
      "/panels/0",
      'missing required field "data"',
    ],
    ["panel data bad id", (s) => (s.panels[0].data = "Latency"), "/panels/0/data", "kebab-case id"],
    [
      "panel data number",
      (s) => (s.panels[0].data = 5),
      "/panels/0/data",
      "must be string or array",
    ],
    [
      "panel data empty list",
      (s) => (s.panels[0].data = []),
      "/panels/0/data",
      "must not be empty",
    ],
    [
      "panel data over 4",
      (s) => (s.panels[0].data = ["a", "b", "c", "d", "e"]),
      "/panels/0/data",
      "must have ≤ 4 items",
    ],
    [
      "panel data duplicates",
      (s) => (s.panels[0].data = ["a", "a"]),
      "/panels/0/data",
      "must not contain duplicates",
    ],
    [
      "panel data item bad",
      (s) => (s.panels[0].data = ["a", "B"]),
      "/panels/0/data/1",
      "kebab-case id",
    ],
    [
      "transform over 8",
      (s) => (s.panels[0].transform = Array.from({ length: 9 }, () => ({ op: "rate" }))),
      "/panels/0/transform",
      "must have ≤ 8 items",
    ],
    [
      "encoding color bad",
      (s) => (s.panels[0].encoding = { color: "1x" }),
      "/panels/0/encoding/color",
      "a label name",
    ],
    [
      "axis scale",
      (s) => (s.panels[0].encoding = { y: { scale: "logg" } }),
      "/panels/0/encoding/y/scale",
      "must be one of",
      'did you mean "log"?',
    ],
    [
      "axis unit empty",
      (s) => (s.panels[0].encoding = { y: { unit: "" } }),
      "/panels/0/encoding/y/unit",
      "must not be empty",
    ],
    [
      "axis unit long",
      (s) => (s.panels[0].encoding = { y: { unit: long(33) } }),
      "/panels/0/encoding/y/unit",
      "must be ≤ 32 chars",
    ],
    // panel rules (if/then)
    [
      "dual axis needs 2 entries (string)",
      (s) => Object.assign(s.panels[0], { chart: "line-dual-axis" }),
      "/panels/0/data",
      "must be array",
    ],
    [
      "dual axis needs 2 entries (one)",
      (s) => Object.assign(s.panels[0], { chart: "line-dual-axis", data: ["latency"] }),
      "/panels/0/data",
      "must have ≥ 2 items",
    ],
    [
      "dual axis needs 2 entries (three)",
      (s) => Object.assign(s.panels[0], { chart: "line-dual-axis", data: ["a", "b", "c"] }),
      "/panels/0/data",
      "must have ≤ 2 items",
    ],
    [
      "scatter correlation needs 2 entries",
      (s) =>
        Object.assign(s.panels[0], { chart: "scatter", intent: "correlation", data: ["latency"] }),
      "/panels/0/data",
      "must have ≥ 2 items",
    ],
    ...["flame", "flame-diff", "trace-waterfall", "trace-list", "log-table", "single-value"].map(
      (intent): SchemaCase => [
        `${intent} takes one entry`,
        (s) => Object.assign(s.panels[0], { intent, data: ["latency", "archive"] }),
        "/panels/0/data",
        "must have ≤ 1 items",
      ],
    ),
    [
      "diff needs exactly one entry",
      (s) =>
        Object.assign(s.panels[0], {
          data: ["latency", "archive"],
          transform: [{ op: "diff", baseline: "archive" }],
        }),
      "/panels/0/data",
      "must have ≤ 1 items",
    ],
    [
      "y2 only with dual axis",
      (s) => (s.panels[0].encoding = { y2: {} }),
      "/panels/0/chart",
      'must be "line-dual-axis"',
    ],
    [
      "x only with scatter",
      (s) => (s.panels[0].encoding = { x: {} }),
      "/panels/0/chart",
      'must be "scatter"',
    ],
  ];

  it.each(cases)("%s", (_name, edit, pointer, detail, suggestion) => {
    const diags = mutated(edit);
    const d = diags.find(
      (x) => x.code === "E_SCHEMA" && x.pointer === pointer && x.message.includes(detail),
    );
    expect(d, JSON.stringify(diags)).toBeDefined();
    expect(d!.message.startsWith(prefix(pointer, ""))).toBe(true);
    if (suggestion) expect(d!.suggestion).toBe(suggestion);
    expect(d!.severity).toBe("error");
    expect(d!.file).toBe("spec.json");
  });

  it("does not emit the Ajv if/oneOf wrapper errors", () => {
    for (const [, edit] of cases) {
      for (const d of mutated(edit)) {
        expect(d.message).not.toMatch(/must match "then" schema|exactly one schema in oneOf/);
      }
    }
  });
});

describe("parseSpec: transforms", () => {
  const withOps = (...ops: unknown[]) => mutated((s) => (s.panels[0].transform = ops));

  it("unknown op gets a did-you-mean", () => {
    const d = withOps({ op: "histogram_quantil", q: 0.5 });
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({
      code: "E_SCHEMA",
      pointer: "/panels/0/transform/0/op",
      message: '/panels/0/transform/0/op: unknown op "histogram_quantil"',
      suggestion: 'did you mean "histogram_quantile"?',
    });
  });

  it("unknown op far from every op lists the ops", () => {
    const d = withOps({ op: "zzzzzzzz" });
    expect(d[0]!.suggestion).toMatch(
      /^allowed: rate, increase, sum, avg, min, max, histogram_quantile/,
    );
  });

  it("missing op and non-string op", () => {
    expect(withOps({})[0]).toMatchObject({ code: "E_SCHEMA", pointer: "/panels/0/transform/0" });
    expect(withOps({})[0]!.message).toContain('missing required field "op"');
    expect(withOps({ op: 5 })[0]).toMatchObject({ pointer: "/panels/0/transform/0/op" });
    expect(withOps(5)[0]!.message).toBe("/panels/0/transform/0: must be object");
  });

  it("reports only the selected op's errors", () => {
    const d = withOps({ op: "topk", k: 0, by: "x" });
    expect(d.map((x) => [x.pointer, x.message])).toEqual([
      ["/panels/0/transform/0/by", '/panels/0/transform/0/by: must be one of "max", "avg", "last"'],
      ["/panels/0/transform/0/k", "/panels/0/transform/0/k: must be ≥ 1"],
    ]);
  });

  const bad: Array<[string, unknown, string, string]> = [
    ["sum without by", { op: "sum" }, "/panels/0/transform/0", 'missing required field "by"'],
    [
      "sum by 17",
      { op: "sum", by: Array.from({ length: 17 }, (_, i) => `l${i}`) },
      "/panels/0/transform/0/by",
      "must have ≤ 16 items",
    ],
    [
      "sum by duplicate",
      { op: "max", by: ["a", "a"] },
      "/panels/0/transform/0/by",
      "must not contain duplicates",
    ],
    ["sum by bad label", { op: "avg", by: ["0a"] }, "/panels/0/transform/0/by/0", "a label name"],
    [
      "histogram_quantile q>1",
      { op: "histogram_quantile", q: 1.5 },
      "/panels/0/transform/0/q",
      "must be ≤ 1",
    ],
    [
      "histogram_quantile q missing",
      { op: "histogram_quantile" },
      "/panels/0/transform/0",
      'missing required field "q"',
    ],
    ["percentile q<0", { op: "percentile", q: -0.1 }, "/panels/0/transform/0/q", "must be ≥ 0"],
    [
      "percentile step",
      { op: "percentile", q: 0.5, step: "5" },
      "/panels/0/transform/0/step",
      "a duration",
    ],
    ["topk k>100", { op: "topk", k: 101, by: "max" }, "/panels/0/transform/0/k", "must be ≤ 100"],
    [
      "topk k fractional",
      { op: "bottomk", k: 1.5, by: "max" },
      "/panels/0/transform/0/k",
      "must be integer",
    ],
    [
      "topk by missing",
      { op: "topk", k: 3 },
      "/panels/0/transform/0",
      'missing required field "by"',
    ],
    [
      "filter operator",
      { op: "filter", label: "a", operator: "==", value: "x" },
      "/panels/0/transform/0/operator",
      "must be one of",
    ],
    [
      "filter value long",
      { op: "filter", label: "a", operator: "=", value: "x".repeat(257) },
      "/panels/0/transform/0/value",
      "must be ≤ 256 chars",
    ],
    [
      "filter label missing",
      { op: "filter", operator: "=", value: "x" },
      "/panels/0/transform/0",
      'missing required field "label"',
    ],
    [
      "window end missing",
      { op: "window", start: "2026-12-06T10:00:00Z" },
      "/panels/0/transform/0",
      'missing required field "end"',
    ],
    [
      "window start bad",
      { op: "window", start: "now", end: "2026-12-06T10:00:00Z" },
      "/panels/0/transform/0/start",
      "an ISO 8601 time",
    ],
    [
      "resample step missing",
      { op: "resample" },
      "/panels/0/transform/0",
      'missing required field "step"',
    ],
    [
      "count_over_time by dup",
      { op: "count_over_time", by: ["a", "a"] },
      "/panels/0/transform/0/by",
      "must not contain duplicates",
    ],
    [
      "group_by_level step",
      { op: "group_by_level", step: "1y" },
      "/panels/0/transform/0/step",
      "a duration",
    ],
    [
      "bucketize buckets 1",
      { op: "bucketize", buckets: 1 },
      "/panels/0/transform/0/buckets",
      "must be ≥ 2",
    ],
    [
      "bucketize buckets 101",
      { op: "bucketize", buckets: 101 },
      "/panels/0/transform/0/buckets",
      "must be ≤ 100",
    ],
    [
      "bucketize scale",
      { op: "bucketize", scale: "sqrt" },
      "/panels/0/transform/0/scale",
      "must be one of",
    ],
    [
      "diff baseline missing",
      { op: "diff" },
      "/panels/0/transform/0",
      'missing required field "baseline"',
    ],
    [
      "diff baseline bad",
      { op: "diff", baseline: "Base" },
      "/panels/0/transform/0/baseline",
      "kebab-case id",
    ],
  ];
  it.each(bad)("%s", (_name, op, pointer, detail) => {
    const d = withOps(op);
    expect(
      d.find((x) => x.code === "E_SCHEMA" && x.pointer === pointer && x.message.includes(detail)),
      JSON.stringify(d),
    ).toBeDefined();
  });

  it("an extra field on an op is E_UNKNOWN_FIELD", () => {
    const d = withOps({ op: "rate", by: ["a"] });
    expect(d.map((x) => [x.code, x.pointer])).toEqual([
      ["E_UNKNOWN_FIELD", "/panels/0/transform/0/by"],
    ]);
  });
});

describe("parseSpec: determinism and ordering", () => {
  it("is repeatable and independent of the call history", () => {
    const text = JSON.stringify({
      ...validSpec(),
      zzz: 1,
      titel: 2,
      data: { Bad: { file: 1 }, a: {} },
    });
    const a = parseSpec(text, "s.json");
    const b = parseSpec(text, "s.json");
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("sorts by pointer segments (numeric order), then code", () => {
    const s = validSpec();
    s.panels = Array.from({ length: 11 }, (_, i) => ({
      ...s.panels[0],
      id: `p${"abcdefghijk"[i]}`,
      title: "",
    }));
    s.zzz = 1;
    s.aaa = 1;
    const pointers = parse(s).map((d) => d.pointer);
    expect(pointers).toEqual([
      "/aaa",
      ...Array.from({ length: 11 }, (_, i) => `/panels/${i}/title`),
      "/zzz",
    ]);
  });

  it("puts a parent before its children and orders codes within a pointer", () => {
    const d = mutated((s) => {
      s.data.a = { file: "x", source: "s" };
    });
    expect(d.map((x) => x.pointer)).toEqual(["/data/a", "/data/a/file"]);
    expect(d.map((x) => x.code)).toEqual(["E_SCHEMA", "E_UNKNOWN_FIELD"]);
  });

  it("does not report one problem twice", () => {
    const d = mutated((s) => (s.panels[0].data = ["a", "a", "a"]));
    const keys = d.map((x) => `${x.code}${x.pointer}${x.message}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("parseSpec: untrusted text", () => {
  it("strips control characters and bidi marks from echoed names", () => {
    const d = mutated((s) => (s["a\u001b[31mred\u202eb"] = 1));
    expect(d[0]!.code).toBe("E_UNKNOWN_FIELD");
    expect(d[0]!.message.includes("\u001b") || d[0]!.message.includes("\u202e")).toBe(false);
    expect(d[0]!.message.length).toBeLessThanOrEqual(300);
  });

  it("caps long messages at 300 chars", () => {
    const d = mutated((s) => (s["x".repeat(2000)] = 1));
    expect(d[0]!.message.length).toBeLessThanOrEqual(300);
  });
});

describe("parseSpec: review fixes", () => {
  it("ignores one leading UTF-8 BOM", () => {
    const text = JSON.stringify(validSpec());
    expect(parseSpec("﻿" + text, "s.json").diagnostics).toEqual([]);
    expect(parseSpec("﻿﻿" + text, "s.json").diagnostics[0]?.code).toBe("E_SPEC_PARSE");
  });

  it("never splits a surrogate pair when cutting a message to 300 chars", () => {
    const s = validSpec();
    s.title = "ok";
    s.panels[0].id = "a".repeat(298) + "\u{1F600}x"; // unknown-id style message may embed the value
    s["x".repeat(297) + "\u{1F600}\u{1F600}"] = 1; // unknown field name near the cut
    const diags = parse(s);
    expect(diags.length).toBeGreaterThan(0);
    for (const d of diags) {
      expect(d.message.length).toBeLessThanOrEqual(300);
      expect(d.message).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      expect(d.message).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    }
  });

  it("applies filter regex rules through compileFilterRegex", () => {
    const s = validSpec();
    s.panels[0].transform = [{ op: "filter", label: "a", operator: "=~", value: "(a+)+" }];
    expect(parse(s)[0]).toMatchObject({ code: "E_SCHEMA", pointer: "/panels/0/transform/0/value" });
    s.panels[0].transform = [{ op: "filter", label: "a", operator: "=~", value: "a".repeat(256) }];
    expect(parse(s)).toEqual([]);
    s.panels[0].transform = [{ op: "filter", label: "a", operator: "!~", value: "a".repeat(257) }];
    expect(parse(s)[0]).toMatchObject({ code: "E_SCHEMA" });
  });

  it("fills the documented defaults", () => {
    const schema = JSON.parse(
      readFileSync(new URL("../../../../schema/v1.json", import.meta.url), "utf8"),
    );
    expect(schema.$defs.Layout.default).toEqual({ columns: 1 });
    expect(schema.$defs["query/pprof-http"].properties.seconds.default).toBe(10);
  });
});
