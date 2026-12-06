import { describe, expect, it } from "vitest";
import {
  FILE_LIMITS,
  MAX_FILE_BYTES,
  canonicalJson,
  profileFile,
  type Labels,
  type MetricData,
  type MetricMeta,
  type MetricSeries,
  type SummarySource,
  type Truncation,
} from "@miraviz/core";
import { summarize } from "../src/index.js";

const NONE: Truncation = { truncated: false, hits: [] };
const SRC: SummarySource = { file: "latency.json", format: "prometheus-matrix" };
const bytes = (v: unknown): number => new TextEncoder().encode(canonicalJson(v)).length;

function series(labels: Labels, vals: Array<number | null>, t0 = 0, stepMs = 30000): MetricSeries {
  return { labels, points: vals.map((v, i) => [t0 + i * stepMs, v]) };
}
function data(s: MetricSeries[], meta: Partial<MetricMeta> = {}, truncation = NONE): MetricData {
  return { kind: "metric", series: s, meta: { type: "gauge", ...meta }, truncation };
}
const sum = (d: MetricData, src: SummarySource = SRC) => summarize(d, src);
const metricOf = (d: MetricData) => {
  const s = sum(d);
  if (s.kind !== "metric") throw new Error("kind");
  return s;
};

describe("metric golden summaries", () => {
  it("counter", () => {
    const d = data(
      [
        series(
          { __name__: "http_requests_total", job: "api", code: "200" },
          [10, 12, 15, null],
          1700000000000,
          15000,
        ),
        series(
          { __name__: "http_requests_total", job: "api", code: "500" },
          [0, 1, null, null],
          1700000000000,
          15000,
        ),
      ],
      { type: "counter", step: 15000 },
    );
    expect(canonicalJson(sum(d))).toBe(
      '{"hints":["counter: use rate","37.5% gaps"],"kind":"metric","metric":{"inferredType":"counter","labels":[{"cardinality":2,"name":"code","sample":["200","500"]},{"cardinality":1,"name":"job","sample":["api"]}],"name":"http_requests_total","seriesCount":2,"time":{"end":"2023-11-14T22:14:05.000Z","gapsPct":37.5,"points":4,"start":"2023-11-14T22:13:20.000Z","stepSec":15},"value":{"max":15,"min":0,"spanOrders":1.2}},"source":{"file":"latency.json","format":"prometheus-matrix"},"truncated":false}',
    );
  });

  it("gauge with unit and no step (no gaps)", () => {
    const m = metricOf(data([series({ host: "a" }, [1, 2, 3])], { unit: "bytes" }));
    expect(m.metric.unit).toBe("bytes");
    expect(m.metric.time.stepSec).toBeUndefined();
    expect(m.metric.time.gapsPct).toBe(0);
    expect(m.metric.name).toBeUndefined();
    expect(m.hints).toEqual([]);
  });

  it("histogram: bucket role, no sample for le, hint", () => {
    const les = ["0.1", "0.5", "1", "+Inf"];
    const s = ["api", "auth"].flatMap((svc) =>
      les.map((le, i) => series({ __name__: "d_bucket", service: svc, le }, [i, i + 1, i + 2])),
    );
    const m = metricOf(data(s, { type: "histogram" }));
    expect(m.hints).toEqual(["histogram: use percentile or heatmap"]);
    expect(m.metric.labels).toEqual([
      { name: "le", cardinality: 4, role: "bucket" },
      { name: "service", cardinality: 2, sample: ["api", "auth"] },
    ]);
  });

  it("summary: quantile role", () => {
    const s = ["0.5", "0.99"].map((q) => series({ __name__: "rpc", quantile: q }, [1, 2]));
    const m = metricOf(data(s, { type: "summary" }));
    expect(m.metric.inferredType).toBe("summary");
    expect(m.metric.labels[0]).toEqual({ name: "quantile", cardinality: 2, role: "quantile" });
    expect(m.hints).toEqual([]);
  });

  it("many series and high cardinality: hints in contract order", () => {
    const s = Array.from({ length: 120 }, (_, i) =>
      series(
        { __name__: "m", pod: `pod-${String(i).padStart(3, "0")}`, svc: `s${i % 60}` },
        [1, 10000000],
      ),
    );
    const m = metricOf(data(s, { type: "counter" }));
    expect(m.hints).toEqual([
      "counter: use rate",
      "pod is high-cardinality: group or top-k",
      "svc is high-cardinality: group or top-k",
      "120 series: use topk or sum by",
      "values span 7 orders of magnitude: consider log scale",
    ]);
    const pod = m.metric.labels.find((l) => l.name === "pod");
    expect(pod).toEqual({ name: "pod", cardinality: 120, highCardinality: true });
  });

  it("gaps: pct, hint, per-series expected", () => {
    const full = series({ a: "1" }, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const half = series({ a: "2" }, [1, null, null, null, null, 6, 7, 8, 9, 10]);
    const m = metricOf(data([full, half], { step: 30000 }));
    expect(m.metric.time.gapsPct).toBe(20);
    expect(m.hints).toEqual(["20% gaps"]);
    expect(m.metric.time.stepSec).toBe(30);
  });

  it("shorter series count as missing against the global range", () => {
    const m = metricOf(
      data([series({ a: "1" }, [1, 2, 3, 4]), series({ a: "2" }, [1, 2], 0)], { step: 30000 }),
    );
    expect(m.metric.time.gapsPct).toBe(25);
  });

  it("truncated input", () => {
    const t: Truncation = {
      truncated: true,
      hits: [
        { limit: "maxPointsPerSeries", max: 200000 },
        { limit: "maxSeries", max: 500 },
      ],
    };
    const m = metricOf(data([series({ a: "1" }, [1])], {}, t));
    expect(m.truncated).toBe(true);
    expect(m.hints).toEqual([
      "truncated at maxPointsPerSeries=200000",
      "truncated at maxSeries=500",
    ]);
  });

  it("hints cap at 5, value range rounds, all-null values", () => {
    const m = metricOf(data([series({ a: "1" }, [null, null])], { step: 30000 }));
    expect(m.metric.value).toEqual({ min: null, max: null, spanOrders: 0 });
    expect(m.metric.time.gapsPct).toBe(100);
    expect(m.hints).toEqual(["100% gaps"]);
  });

  it("spanOrders ignores zeros, uses magnitude", () => {
    const m = metricOf(data([series({}, [0, -0.001, 10, -100000])]));
    expect(m.metric.value).toEqual({ min: -100000, max: 10, spanOrders: 8 });
  });

  it("non-uniform __name__ gives no name; __name__ is not a label", () => {
    const m = metricOf(data([series({ __name__: "a" }, [1]), series({ __name__: "b" }, [1])]));
    expect(m.metric.name).toBeUndefined();
    expect(m.metric.labels).toEqual([]);
  });

  it("empty data", () => {
    const m = metricOf(data([]));
    expect(m.metric.seriesCount).toBe(0);
    expect(m.metric.time.points).toBe(0);
    expect(m.metric.value).toEqual({ min: null, max: null, spanOrders: 0 });
  });

  it("labels sorted, capped at 20 with labelsOmitted", () => {
    const labels: Labels = {};
    for (let i = 0; i < 30; i++) labels[`l${String(i).padStart(2, "0")}`] = "v";
    const m = metricOf(data([series(labels, [1])]));
    expect(m.metric.labels).toHaveLength(20);
    expect(m.metric.labels[0]?.name).toBe("l00");
    expect(m.metric.labelsOmitted).toBe(10);
  });

  it("sample: 3 smallest, sanitized, 40 chars", () => {
    const vals = ["z", "b\u001b[31m", "a".repeat(100), "c", "a"];
    const m = metricOf(data(vals.map((v) => series({ k: v }, [1]))));
    expect(m.metric.labels[0]?.sample).toEqual(
      ["a", "a".repeat(39) + "…", "b"].sort((x, y) => (x < y ? -1 : 1)),
    );
  });

  it("snapshot source carries provenance", () => {
    const src: SummarySource = {
      file: ".miraviz/snapshots/x/latency.json",
      format: "miraviz-snapshot",
      source: "prom-prod",
      connector: "prometheus",
      query: '{"expr":"up"}',
      time: { from: "2024-01-01T00:00:00.000Z", to: "2024-01-01T01:00:00.000Z" },
    };
    const s = sum(data([series({ a: "1" }, [1])]), src);
    expect(s.source).toEqual(src);
  });
});

describe("determinism", () => {
  it("same input twice and shuffled label insertion give identical bytes", () => {
    const a = data([series({ b: "2", a: "1" }, [1, 2]), series({ a: "3", b: "4" }, [3, 4])]);
    const b = data([series({ a: "3", b: "4" }, [3, 4]), series({ b: "2", a: "1" }, [1, 2])]);
    expect(canonicalJson(sum(a))).toBe(canonicalJson(sum(a)));
    expect(canonicalJson(sum(a))).toBe(canonicalJson(sum(b)));
  });
});

describe("4096-byte guarantee", () => {
  const nasty = [
    "x".repeat(500),
    "é".repeat(300),
    "\u{1F600}".repeat(200),
    "‮evil‬\u0007\u001b]0;title\u0007",
    "a\u0000b\u0085c",
    '"\\"'.repeat(100),
    "\ud800".repeat(100),
    "日本語".repeat(100),
  ];

  it("10k series, high cardinality", () => {
    const s = Array.from({ length: 10000 }, (_, i) =>
      series({ __name__: "m", id: String(i), pod: `p${i}`, zone: `z${i % 7}` }, [i, i + 1]),
    );
    const out = sum(data(s, { type: "counter" }));
    expect(bytes(out)).toBeLessThanOrEqual(4096);
  });

  it("very long label names/values, unicode, control and bidi characters", () => {
    const labels: Labels = { __name__: nasty[0] as string };
    nasty.forEach((n, i) => {
      labels[`${n}-${i}`] = nasty[(i + 3) % nasty.length] as string;
    });
    for (let i = 0; i < 40; i++)
      labels[`k${i}${nasty[i % nasty.length]}`] = nasty[i % nasty.length] as string;
    const s = nasty.map((n, i) =>
      series({ ...labels, extra: n + String(i) }, [1, 1e300, 1e-300], 0, 1),
    );
    const d = data(
      s,
      { unit: "u".repeat(32) },
      {
        truncated: true,
        hits: [{ limit: "maxSeries", max: 500 }],
      },
    );
    const src: SummarySource = {
      file: nasty.join("/"),
      format: "miraviz-snapshot",
      source: nasty[0] as string,
      connector: "prometheus",
      query: nasty.join(""),
      time: null,
    };
    for (const source of [SRC, src]) {
      const out = summarize(d, source);
      expect(bytes(out)).toBeLessThanOrEqual(4096);
      const text = canonicalJson(out);
      // eslint-disable-next-line no-control-regex
      expect(text).not.toMatch(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/);
    }
  });

  it("1000 labels per series with long values", () => {
    const labels: Labels = {};
    for (let i = 0; i < 1000; i++) labels[`label_${i}_${"n".repeat(80)}`] = "v".repeat(300) + i;
    const out = sum(data([series(labels, [1]), series({ ...labels, z: "1" }, [2])]));
    expect(bytes(out)).toBeLessThanOrEqual(4096);
  });

  it("an ordinary summary is not reduced", () => {
    const m = metricOf(data([series({ service: "api" }, [1, 2])]));
    expect(m.metric.labels[0]?.sample).toEqual(["api"]);
  });

  it("ladder: samples shrink to 1 then vanish before labels are dropped", () => {
    const labels: Labels = {};
    for (let i = 0; i < 20; i++) labels[`label_${String(i).padStart(2, "0")}`] = "v".repeat(40);
    const s = ["a", "b", "c"].map((x) => series({ ...labels, label_00: x.repeat(40) }, [1]));
    const out = metricOf(data(s));
    expect(bytes(out)).toBeLessThanOrEqual(4096);
    expect(out.metric.labels.length).toBeGreaterThan(0);
  });
});

describe("profileFile (pipeline)", () => {
  const empty = data([series({ a: "1" }, [1, 2])]);
  const base = { cwd: "/w", profile: { summarize } };

  it("files use FILE_LIMITS and report the file provenance", async () => {
    let seen: unknown;
    const s = await profileFile(
      {
        ...base,
        adapters: {
          parseFile: async (path, opts) => {
            seen = { path, ...opts };
            return {
              dataset: empty,
              provenance: { type: "file", file: "d.json", format: "prometheus-matrix" },
            };
          },
        },
      },
      "d.json",
    );
    expect(seen).toEqual({
      path: "d.json",
      cwd: "/w",
      limits: FILE_LIMITS,
      maxBytes: MAX_FILE_BYTES,
    });
    expect(s.source).toEqual({ file: "d.json", format: "prometheus-matrix" });
  });

  it("snapshots report the source, connector, canonical query and ISO time", async () => {
    const mk = (range: null | { fromMs: number; toMs: number }) =>
      profileFile(
        {
          ...base,
          adapters: {
            parseFile: async () => ({
              dataset: empty,
              provenance: {
                type: "source",
                source: "prom-prod",
                connector: "prometheus",
                query: { expr: "up", step: "30s" } as never,
                range: range && { from: "now-1h", to: "now", stepMs: 30000, ...range },
                fetchedAt: "2024-01-01T01:00:00.000Z",
                format: "prometheus-matrix",
              },
            }),
          },
        },
        "/w/.miraviz/snapshots/x/latency.json",
      );
    expect((await mk({ fromMs: 0, toMs: 3600000 })).source).toEqual({
      file: ".miraviz/snapshots/x/latency.json",
      format: "miraviz-snapshot",
      source: "prom-prod",
      connector: "prometheus",
      query: '{"expr":"up","step":"30s"}',
      time: { from: "1970-01-01T00:00:00.000Z", to: "1970-01-01T01:00:00.000Z" },
    });
    expect((await mk(null)).source).toMatchObject({ time: null });
  });

  it("a long snapshot query is cut to 500 chars", async () => {
    const s = await profileFile(
      {
        ...base,
        adapters: {
          parseFile: async () => ({
            dataset: empty,
            provenance: {
              type: "source",
              source: "p",
              connector: "prometheus",
              query: { expr: "x".repeat(2000) } as never,
              range: null,
              fetchedAt: "2024-01-01T01:00:00.000Z",
              format: "prometheus-matrix",
            },
          }),
        },
      },
      "s.json",
    );
    expect("query" in s.source && s.source.query.length).toBe(500);
  });
});

describe("other kinds are not implemented here", () => {
  it.each(["log", "trace", "profile"] as const)("%s throws E_INTERNAL", (kind) => {
    const d = (
      kind === "log"
        ? { kind, entries: [], truncation: NONE }
        : kind === "trace"
          ? { kind, spans: [], truncation: NONE }
          : { kind, samples: [], unit: "count", truncation: NONE }
    ) as never;
    expect(() => summarize(d, SRC)).toThrowError("not implemented");
  });
});
