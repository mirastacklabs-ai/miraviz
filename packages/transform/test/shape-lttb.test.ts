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
  it("gapsPct clamps missing at >= 0 per series (D-42)", () => {
    const dup = {
      labels: { a: "1" },
      points: [
        [0, 1],
        [0, 2],
        [0, 3],
        [1000, 4],
      ] as Array<[number, number | null]>,
    };
    const gap = ser({ a: "2" }, [1, null]);
    // series 1 has 4 non-null for expected 2 (clamped to 0 missing); series 2 misses 1 of 2 -> 25%
    expect(shapeOf(met([dup, gap], "gauge", { step: 1000 }))).toMatchObject({ gapsPct: 25 });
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
  it("hard cap with nulls (Q02)", () => {
    const run = (vals: Array<number | null>, max: number) => {
      const d = deepFreeze(met([ser({}, vals)]));
      const o = downsample(d, "line", max);
      if (o.kind !== "metric") throw new Error();
      return o.series[0]!.points;
    };
    // all-null: runs collapse to a single null
    expect(run(Array(500).fill(null), 50)).toEqual([[0, null]]);
    // alternating null/value
    const alt = Array.from({ length: 1000 }, (_, i) => (i % 2 === 0 ? i : null));
    const a = run(alt, 100);
    expect(a.length).toBeLessThanOrEqual(100);
    expect(a.some((p) => p[1] === null)).toBe(true);
    // nulls >= maxPoints
    const many = Array.from({ length: 400 }, (_, i) => (i % 2 === 0 ? i : null));
    const m = run(many, 40);
    expect(m.length).toBeLessThanOrEqual(40);
    expect(m.length).toBeGreaterThan(0);
    // consecutive null runs collapse to one
    const gap = [1, 2, 3, null, null, null, 4, 5, 6, 7, 8, 9];
    const g = run(gap, 8);
    expect(g.filter((p) => p[1] === null)).toHaveLength(1);
    expect(g.length).toBeLessThanOrEqual(8);
  });
  it("series within the limit is unchanged", () => {
    const d = met([ser({}, [1, 2, 3])]);
    expect(downsample(d, "line")).toBe(d);
  });
});
