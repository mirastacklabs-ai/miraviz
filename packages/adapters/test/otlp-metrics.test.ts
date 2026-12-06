import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseStream } from "../src/index.js";
import { otlpMetrics } from "../src/formats/otlp-metrics.js";
import { head, metric, opts, rejects, stream } from "./util.js";

const fixture = readFileSync(new URL("./fixtures/otlp-metrics.json", import.meta.url), "utf8");
const T0 = "1700000000000000000";
const T1 = "1700000015000000000";

const wrap = (metrics: unknown[], resourceAttrs: unknown[] = []): string =>
  JSON.stringify({
    resourceMetrics: [
      {
        resource: { attributes: resourceAttrs },
        scopeMetrics: [{ scope: { name: "s" }, metrics }],
      },
    ],
  });
const parse = async (text: string, o = opts()) =>
  metric((await parseStream("otlp-metrics", stream(text, 11), o)).dataset);

describe("otlp-metrics", () => {
  it("gauge: resource + scope + point attributes and __name__ become labels; unit 1 -> none", async () => {
    const d = await parse(fixture);
    expect(d.series).toHaveLength(1);
    expect(d.series[0]?.labels).toEqual({
      __name__: "queue.depth",
      otel_scope_name: "lib",
      otel_scope_version: "1.0",
      queue: "a",
      "service.name": "checkout",
    });
    expect(d.series[0]?.points).toEqual([
      [1700000000000, 4],
      [1700000015000, 5.5],
    ]);
    expect(d.meta).toEqual({ type: "gauge", step: 15000 });
  });

  it("monotonic Sum -> counter; non-monotonic Sum -> gauge; unit mapping", async () => {
    const sum = (mono: boolean): unknown => ({
      name: "bytes.sent",
      unit: "By",
      sum: { isMonotonic: mono, dataPoints: [{ timeUnixNano: T0, asInt: "5" }] },
    });
    const c = await parse(wrap([sum(true)]));
    expect(c.meta.type).toBe("counter");
    expect(c.meta.unit).toBe("bytes");
    expect((await parse(wrap([sum(false)]))).meta.type).toBe("gauge");
  });

  it.each([
    ["s", "seconds"],
    ["ms", "milliseconds"],
    ["us", "microseconds"],
    ["ns", "nanoseconds"],
    ["By", "bytes"],
    ["%", "percent"],
  ])("unit %s -> %s", async (u, expected) => {
    const d = await parse(
      wrap([{ name: "m", unit: u, gauge: { dataPoints: [{ timeUnixNano: T0, asInt: "1" }] } }]),
    );
    expect(d.meta.unit).toBe(expected);
  });

  it("Histogram -> cumulative _bucket series with le, last bucket +Inf; type histogram", async () => {
    const d = await parse(
      wrap([
        {
          name: "req.duration",
          unit: "s",
          histogram: {
            dataPoints: [
              {
                timeUnixNano: T0,
                bucketCounts: ["1", "2", "3"],
                explicitBounds: [0.1, 1],
                count: "6",
                sum: 3,
              },
              { timeUnixNano: T1, bucketCounts: ["2", "2", "3"], explicitBounds: [0.1, 1] },
            ],
          },
        },
      ]),
    );
    expect(d.series.map((s) => s.labels["le"])).toEqual(["+Inf", "0.1", "1"]);
    const byLe = Object.fromEntries(
      d.series.map((s) => [s.labels["le"], s.points.map((p) => p[1])]),
    );
    expect(byLe).toEqual({ "0.1": [1, 2], "1": [3, 4], "+Inf": [6, 7] });
    expect(d.series[0]?.labels["__name__"]).toBe("req.duration_bucket");
    expect(d.meta.type).toBe("histogram");
    expect(d.meta.unit).toBe("seconds");
  });

  it("Summary -> one series per quantile; type summary", async () => {
    const d = await parse(
      wrap([
        {
          name: "lat",
          summary: {
            dataPoints: [
              {
                timeUnixNano: T0,
                count: "3",
                sum: 1,
                quantileValues: [
                  { quantile: 0.5, value: 1 },
                  { quantile: 0.99, value: 9 },
                ],
              },
            ],
          },
        },
      ]),
    );
    expect(d.series.map((s) => s.labels["quantile"])).toEqual(["0.5", "0.99"]);
    expect(d.meta.type).toBe("summary");
  });

  it("mixed metric types fall through to inference; stringifies non-string attributes; skips unsupported types", async () => {
    const d = await parse(
      wrap(
        [
          {
            name: "a_total",
            gauge: {
              dataPoints: [
                {
                  timeUnixNano: T0,
                  asInt: "1",
                  attributes: [
                    { key: "n", value: { intValue: "7" } },
                    { key: "ok", value: { boolValue: true } },
                    {
                      key: "arr",
                      value: { arrayValue: { values: [{ stringValue: "x" }, { intValue: "1" }] } },
                    },
                  ],
                },
              ],
            },
          },
          { name: "skipped", exponentialHistogram: { dataPoints: [] } },
        ],
        [{ key: "host", value: { stringValue: "h" } }],
      ),
    );
    expect(d.series).toHaveLength(1);
    expect(d.series[0]?.labels).toMatchObject({ n: "7", ok: "true", arr: '["x","1"]', host: "h" });
    expect(d.meta.type).toBe("gauge"); // single OTLP type (gauge) wins over the _total name rule
  });

  it("metricTypeOverride beats OTLP metadata", async () => {
    const d = await parse(fixture, opts({ metricTypeOverride: "counter" }));
    expect(d.meta.type).toBe("counter");
  });

  it("truncates series", async () => {
    const pts = [0, 1, 2].map((i) => ({
      timeUnixNano: T0,
      asInt: "1",
      attributes: [{ key: "i", value: { stringValue: String(i) } }],
    }));
    const d = await parse(
      wrap([{ name: "m", gauge: { dataPoints: pts } }]),
      opts({ limits: { ...opts().limits, maxSeries: 2 } }),
    );
    expect(d.series).toHaveLength(2);
    expect(d.truncation.hits).toEqual([{ limit: "maxSeries", max: 2 }]);
  });

  it("empty resourceMetrics is an empty dataset", async () => {
    expect((await parse(`{"resourceMetrics":[]}`)).series).toEqual([]);
  });

  it("E_PARSE: bad JSON, bad shapes, bad timestamp, bucket mismatch", async () => {
    const code = async (t: string): Promise<string> =>
      (await rejects(parseStream("otlp-metrics", stream(t), opts()))).code;
    expect(await code(`{"resourceMetrics":[`)).toBe("E_PARSE");
    expect(await code(`[1]`)).toBe("E_PARSE");
    expect(await code(`{"resourceMetrics":{}}`)).toBe("E_PARSE");
    expect(await code(`{"resourceMetrics":[1]}`)).toBe("E_PARSE");
    expect(
      await code(wrap([{ name: "m", gauge: { dataPoints: [{ timeUnixNano: "x", asInt: "1" }] } }])),
    ).toBe("E_PARSE");
    expect(
      await code(wrap([{ name: "m", gauge: { dataPoints: [{ timeUnixNano: T0, asInt: "x" }] } }])),
    ).toBe("E_PARSE");
    expect(
      await code(
        wrap([
          {
            name: "m",
            histogram: {
              dataPoints: [{ timeUnixNano: T0, bucketCounts: ["1"], explicitBounds: [1, 2] }],
            },
          },
        ]),
      ),
    ).toBe("E_PARSE");
    expect(await code(wrap([{ unit: "s" }]))).toBe("E_PARSE");
  });

  it("E_FILE_TOO_LARGE", async () => {
    expect(
      (await rejects(parseStream("otlp-metrics", stream(fixture), opts({ maxBytes: 100 })))).code,
    ).toBe("E_FILE_TOO_LARGE");
  });

  it("detects the top-level resourceMetrics key only", () => {
    const d = (s: string): boolean => otlpMetrics.detect(head(s));
    expect(d(fixture)).toBe(true);
    expect(d(`{"resourceMetrics":[`)).toBe(true);
    expect(d(`{"resourceLogs":[]}`)).toBe(false);
    expect(d(`{"x":{"resourceMetrics":1}}`)).toBe(false);
    expect(d(`[{"resourceMetrics":1}]`)).toBe(false);
  });
});

describe("otlp-metrics review fixes", () => {
  const gauge = (v: Record<string, unknown>): unknown => ({
    name: "m",
    gauge: { dataPoints: [{ timeUnixNano: T0, ...v }] },
  });

  it.each(["NaN", "Infinity", "-Infinity", ""])("proto3 JSON value %j -> null point", async (x) => {
    const d = await parse(wrap([gauge({ asDouble: x })]));
    expect(d.series[0]?.points).toEqual([[1700000000000, null]]);
  });

  it("junk value stays E_PARSE (also hex)", async () => {
    for (const x of ["abc", "0x10", "1e"]) {
      const e = await rejects(
        parseStream("otlp-metrics", stream(wrap([gauge({ asDouble: x })])), opts()),
      );
      expect(e.code).toBe("E_PARSE");
    }
  });

  it("non-finite histogram bound -> le +Inf / -Inf; NaN bound is E_PARSE", async () => {
    const h = (bounds: unknown[]): unknown => ({
      name: "h",
      histogram: {
        dataPoints: [
          {
            timeUnixNano: T0,
            bucketCounts: bounds.map(() => "1").concat("1"),
            explicitBounds: bounds,
          },
        ],
      },
    });
    const d = await parse(wrap([h(["-Infinity", 1, "Infinity"])]));
    expect(d.series.map((s) => s.labels["le"]).sort()).toEqual(["+Inf", "-Inf", "1"].sort());
    const e = await rejects(parseStream("otlp-metrics", stream(wrap([h(["NaN"])])), opts()));
    expect(e.code).toBe("E_PARSE");
  });

  it("non-finite quantile is E_PARSE", async () => {
    const s = (q: unknown): string =>
      wrap([
        {
          name: "s",
          summary: {
            dataPoints: [{ timeUnixNano: T0, quantileValues: [{ quantile: q, value: 1 }] }],
          },
        },
      ]);
    expect((await parse(s(0.5))).series[0]?.labels["quantile"]).toBe("0.5");
    for (const q of ["NaN", "Infinity"]) {
      expect((await rejects(parseStream("otlp-metrics", stream(s(q)), opts()))).code).toBe(
        "E_PARSE",
      );
    }
  });

  it("D-19: unsupported kinds are skipped; only-unsupported file is E_PARSE naming the kind", async () => {
    const eh = { name: "e", exponentialHistogram: { dataPoints: [] } };
    const mixed = await parse(wrap([eh, gauge({ asInt: "1" })]));
    expect(mixed.series).toHaveLength(1);
    const e = await rejects(parseStream("otlp-metrics", stream(wrap([eh])), opts()));
    expect(e.code).toBe("E_PARSE");
    expect(e.message).toBe("unsupported metric type exponentialHistogram");
    const u = await rejects(
      parseStream("otlp-metrics", stream(wrap([{ name: "x", unit: "1", fancy: {} }])), opts()),
    );
    expect(u.message).toBe("unsupported metric type fancy");
  });

  it("D-20: otel_scope_name / otel_scope_version labels; precedence point > scope > resource", async () => {
    const text = JSON.stringify({
      resourceMetrics: [
        {
          resource: {
            attributes: [
              { key: "k", value: { stringValue: "res" } },
              { key: "r", value: { stringValue: "r" } },
            ],
          },
          scopeMetrics: [
            {
              scope: {
                name: "lib",
                version: "2",
                attributes: [
                  { key: "k", value: { stringValue: "scope" } },
                  { key: "p", value: { stringValue: "scope" } },
                ],
              },
              metrics: [
                {
                  name: "m",
                  gauge: {
                    dataPoints: [
                      {
                        timeUnixNano: T0,
                        asInt: "1",
                        attributes: [{ key: "p", value: { stringValue: "point" } }],
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    });
    expect((await parse(text)).series[0]?.labels).toEqual({
      __name__: "m",
      k: "scope",
      otel_scope_name: "lib",
      otel_scope_version: "2",
      p: "point",
      r: "r",
    });
  });

  it("kvlist attribute values are null-prototype safe (__proto__ key)", async () => {
    const d = await parse(
      wrap([
        {
          name: "m",
          gauge: {
            dataPoints: [
              {
                timeUnixNano: T0,
                asInt: "1",
                attributes: [
                  {
                    key: "o",
                    value: {
                      kvlistValue: { values: [{ key: "__proto__", value: { stringValue: "x" } }] },
                    },
                  },
                ],
              },
            ],
          },
        },
      ]),
    );
    expect(d.series[0]?.labels["o"]).toBe('{"__proto__":"x"}');
    expect(({} as Record<string, unknown>)["x"]).toBeUndefined();
  });
});
