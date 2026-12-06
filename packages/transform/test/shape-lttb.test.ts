import { describe, expect, it } from "vitest";
import type { MetricPoint } from "@miraviz/core";
import { downsample, lttb, shapeOf } from "../src/index.js";
import { TR, deepFreeze, logs, met, prof, ser } from "./util.js";

describe("shapeOf", () => {
  it("metric: labels union sorted, type, unit, spanOrders, gapsPct", () => {
    const d = met(
      [ser({ b: "1", a: "1" }, [1, 1000, 0]), ser({ c: "1" }, [null, 10, 10])],
      "counter",
      { unit: "ms", step: 1000 },
    );
    const s = shapeOf(d);
    expect(s).toEqual({
      kind: "metric",
      labels: ["a", "b", "c"],
      metricType: "counter",
      unit: "ms",
      seriesCount: 2,
      spanOrders: 3,
      gapsPct: 16.7,
      truncation: TR,
    });
  });
  it("metric without step has gapsPct 0; no non-zero value has spanOrders 0; empty", () => {
    expect(shapeOf(met([ser({}, [0, 0])]))).toMatchObject({ spanOrders: 0, gapsPct: 0 });
    expect(shapeOf(met([]))).toMatchObject({
      seriesCount: 0,
      labels: [],
      spanOrders: 0,
      gapsPct: 0,
    });
    expect(shapeOf(met([ser({}, [1, 2])]))).not.toHaveProperty("unit");
  });
  it("log adds level; trace/profile have no labels", () => {
    expect(shapeOf(logs([{ ts: 1, labels: { z: "1" } }, { ts: 2 }]))).toEqual({
      kind: "log",
      labels: ["level", "z"],
      seriesCount: 2,
      truncation: TR,
    });
    expect(
      shapeOf(
        prof([
          [["a"], 1],
          [["a"], 2],
          [["b"], 1],
        ]),
      ),
    ).toMatchObject({ kind: "profile", labels: [], seriesCount: 2 });
    expect(shapeOf({ kind: "trace", spans: [], truncation: TR })).toMatchObject({ seriesCount: 0 });
    expect(
      shapeOf({
        kind: "profile-diff",
        unit: "count",
        samples: [{ stack: ["a"], value: 1, baseline: 0 }],
        totals: { value: 1, baseline: 0 },
        truncation: TR,
      }),
    ).toMatchObject({ kind: "profile-diff", seriesCount: 1 });
  });
});

const line = (n: number): MetricPoint[] =>
  Array.from({ length: n }, (_, i): MetricPoint => [i, Math.sin(i / 7) * 100]);

describe("lttb", () => {
  it("keeps first and last and hits the threshold", () => {
    const p = line(1000);
    const o = lttb(p, 100);
    expect(o).toHaveLength(100);
    expect(o[0]).toBe(p[0]);
    expect(o[99]).toBe(p[999]);
    for (let i = 1; i < o.length; i++) expect(o[i]![0]).toBeGreaterThan(o[i - 1]![0]);
  });
  it("keeps the spike", () => {
    const p = line(500).map((x): MetricPoint => [x[0], 0]);
    p[250] = [250, 1000];
    expect(lttb(p, 20).some((x) => x[1] === 1000)).toBe(true);
  });
  it("short, equal, tiny thresholds", () => {
    expect(lttb([], 10)).toEqual([]);
    expect(lttb(line(5), 10)).toEqual(line(5));
    expect(lttb(line(5), 5)).toEqual(line(5));
    expect(lttb(line(50), 2)).toEqual([line(50)[0], line(50)[49]]);
    expect(lttb(line(50), 1)).toHaveLength(1);
  });
  it("is deterministic", () => {
    expect(lttb(line(3000), 200)).toEqual(lttb(line(3000), 200));
  });
});

describe("downsample", () => {
  const big = deepFreeze(
    met([
      { labels: { a: "1" }, points: line(5000) },
      { labels: { a: "2" }, points: line(10) },
    ]),
  );
  it("caps series above 2000 points on time-axis charts; leaves others", () => {
    const o = downsample(big, "line");
    if (o.kind !== "metric") throw new Error();
    expect(o.series[0]!.points.length).toBeLessThanOrEqual(2000);
    expect(o.series[0]!.points.length).toBeGreaterThan(1900);
    expect(o.series[1]!.points).toBe(big.series[1]!.points);
    expect(o.series[0]!.points[0]).toEqual(big.series[0]!.points[0]);
    expect(o.series[0]!.points.at(-1)).toEqual(big.series[0]!.points.at(-1));
    for (const c of ["area", "area-stacked", "bar", "bar-stacked", "line-dual-axis"] as const)
      expect(downsample(big, c)).not.toBe(big);
    for (const c of ["scatter", "table", "stat", "heatmap"] as const)
      expect(downsample(big, c)).toBe(big);
    expect(downsample(logs([]), "line")).toEqual(logs([]));
  });
  it("custom maxPoints; null points split segments and are kept", () => {
    const pts = line(300);
    pts[100] = [100, null];
    const d = deepFreeze(met([{ labels: {}, points: pts }]));
    const o = downsample(d, "line", 60);
    if (o.kind !== "metric") throw new Error();
    const out = o.series[0]!.points;
    expect(out.length).toBeLessThanOrEqual(62);
    expect(out.filter((p) => p[1] === null)).toEqual([[100, null]]);
    const i = out.findIndex((p) => p[1] === null);
    expect(out[i - 1]![0]).toBeLessThan(100);
    expect(out[i + 1]![0]).toBeGreaterThan(100);
  });
  it("series within the limit is unchanged", () => {
    const d = met([ser({}, [1, 2, 3])]);
    expect(downsample(d, "line")).toBe(d);
  });
});
