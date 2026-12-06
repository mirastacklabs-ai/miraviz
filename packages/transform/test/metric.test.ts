import { describe, expect, it } from "vitest";
import { labelKey } from "@miraviz/core";
import { met, runMetric, ser, vals } from "./util.js";

describe("rate / increase", () => {
  it("divides by seconds, drops the first point, sets gauge and unit/s", () => {
    const d = met([ser({ a: "1" }, [0, 10, 30])], "counter", { unit: "requests" });
    const o = runMetric(d, [{ op: "rate" }]);
    expect(o.series[0]?.points).toEqual([
      [1000, 10],
      [2000, 20],
    ]);
    expect(o.meta).toEqual({ type: "gauge", unit: "requests/s" });
  });
  it("absent unit stays absent", () => {
    expect(runMetric(met([ser({}, [1, 2])], "counter"), [{ op: "rate" }]).meta).toEqual({
      type: "gauge",
    });
  });
  it("counter reset uses the new value", () => {
    const o = runMetric(met([ser({}, [10, 15, 2, 4])], "counter"), [{ op: "rate" }]);
    expect(vals(o.series[0]!)).toEqual([5, 2, 2]);
  });
  it("null on either side gives null", () => {
    const o = runMetric(met([ser({}, [1, null, 5, 6])], "counter"), [{ op: "rate" }]);
    expect(vals(o.series[0]!)).toEqual([null, null, 1]);
  });
  it("single point and empty series give no points; empty input stays empty", () => {
    expect(runMetric(met([ser({}, [3])], "counter"), [{ op: "rate" }]).series[0]?.points).toEqual(
      [],
    );
    expect(runMetric(met([]), [{ op: "rate" }]).series).toEqual([]);
  });
  it("increase keeps unit, no division", () => {
    const o = runMetric(met([ser({}, [0, 10, 3])], "counter", { unit: "bytes" }), [
      { op: "increase" },
    ]);
    expect(vals(o.series[0]!)).toEqual([10, 3]);
    expect(o.meta).toEqual({ type: "gauge", unit: "bytes" });
  });
  it("all-null input stays null", () => {
    expect(
      vals(runMetric(met([ser({}, [null, null, null])]), [{ op: "rate" }]).series[0]!),
    ).toEqual([null, null]);
  });
});

describe("sum / avg / min / max", () => {
  const d = met([
    ser({ job: "a", i: "1" }, [1, 2, null]),
    ser({ job: "a", i: "2" }, [3, null, null]),
    ser({ job: "b", i: "1" }, [10, 20, 30], 0),
  ]);
  it.each([
    ["sum", [4, 2, null]],
    ["avg", [2, 2, null]],
    ["min", [1, 2, null]],
    ["max", [3, 2, null]],
  ] as const)("%s by job", (op, expected) => {
    const o = runMetric(d, [{ op, by: ["job"] }]);
    expect(o.series.map((s) => s.labels)).toEqual([{ job: "a" }, { job: "b" }]);
    expect(vals(o.series[0]!)).toEqual(expected);
  });
  it("by [] merges all and drops other labels", () => {
    const o = runMetric(d, [{ op: "sum", by: [] }]);
    expect(o.series).toHaveLength(1);
    expect(o.series[0]?.labels).toEqual({});
    expect(vals(o.series[0]!)).toEqual([14, 22, 30]);
  });
  it("uses the union of timestamps", () => {
    const o = runMetric(met([ser({ a: "1" }, [1, 1], 0), ser({ a: "2" }, [5, 5], 500)]), [
      { op: "sum", by: [] },
    ]);
    expect(o.series[0]?.points).toEqual([
      [0, 1],
      [500, 5],
      [1000, 1],
      [1500, 5],
    ]);
  });
  it("missing label reads as empty string", () => {
    const o = runMetric(met([ser({ x: "1" }, [1]), ser({}, [2])]), [{ op: "sum", by: ["x"] }]);
    expect(o.series.map((s) => labelKey(s.labels))).toEqual([
      labelKey({ x: "" }),
      labelKey({ x: "1" }),
    ]);
  });
  it("histogram without le in by becomes unknown; with le is kept", () => {
    const h = met([ser({ le: "1" }, [1])], "histogram");
    expect(runMetric(h, [{ op: "sum", by: [] }]).meta.type).toBe("unknown");
    expect(runMetric(h, [{ op: "sum", by: ["le"] }]).meta.type).toBe("histogram");
  });
  it("empty input", () => {
    expect(runMetric(met([]), [{ op: "max", by: [] }]).series).toEqual([]);
  });
  it("hostile label __proto__ is handled", () => {
    const labels = JSON.parse('{"__proto__":"p"}') as Record<string, string>;
    const o = runMetric(met([ser(labels, [1])]), [{ op: "sum", by: ["__proto__"] }]);
    expect(Object.getPrototypeOf(o.series[0]!.labels)).toBe(null);
    expect(Object.hasOwn(o.series[0]!.labels, "__proto__")).toBe(true);
  });
});

describe("histogram_quantile", () => {
  const b = (le: string, vs: Array<number | null>, extra = {}) =>
    ser({ __name__: "d_bucket", le, job: "a", ...extra }, vs);
  const h = (series: ReturnType<typeof b>[]) => met(series, "histogram", { unit: "seconds" });
  it("interpolates within a bucket, regardless of input order", () => {
    const d = h([b("+Inf", [100]), b("10", [100]), b("1", [20]), b("5", [60])]);
    // rank 50 falls in (1,5]: 1 + 4*(50-20)/(60-20) = 4
    const o = runMetric(d, [{ op: "histogram_quantile", q: 0.5 }]);
    expect(o.series).toHaveLength(1);
    expect(o.series[0]?.labels).toEqual({ job: "a" });
    expect(vals(o.series[0]!)).toEqual([4]);
    expect(o.meta).toEqual({ type: "gauge", unit: "seconds" });
  });
  it("numeric (not lexical) le sort", () => {
    const d = h([b("+Inf", [10]), b("10", [10]), b("2", [4]), b("100", [10])]);
    expect(vals(runMetric(d, [{ op: "histogram_quantile", q: 0.2 }]).series[0]!)).toEqual([1]);
  });
  it("quantile in +Inf bucket gives highest finite bound", () => {
    const d = h([b("1", [10]), b("5", [20]), b("+Inf", [100])]);
    expect(vals(runMetric(d, [{ op: "histogram_quantile", q: 0.99 }]).series[0]!)).toEqual([5]);
  });
  it("q = 1 gives the upper bound of the last non-full bucket", () => {
    const d = h([b("1", [10]), b("5", [20]), b("+Inf", [20])]);
    expect(vals(runMetric(d, [{ op: "histogram_quantile", q: 1 }]).series[0]!)).toEqual([5]);
  });
  it("q = 0 follows Prometheus (D-40)", () => {
    const d = h([b("1", [0]), b("5", [20]), b("+Inf", [20])]);
    // D-40: Prometheus rule, no special case; the first bucket (count 0 >= rank 0) is chosen and has no mass -> its lower bound
    expect(vals(runMetric(d, [{ op: "histogram_quantile", q: 0 }]).series[0]!)).toEqual([0]);
  });
  it("first bucket interpolates from 0", () => {
    const d = h([b("10", [10]), b("+Inf", [10])]);
    expect(vals(runMetric(d, [{ op: "histogram_quantile", q: 0.5 }]).series[0]!)).toEqual([5]);
  });
  it("zero total, no +Inf, only +Inf, all-null and no-le series give null / nothing", () => {
    expect(
      vals(
        runMetric(h([b("1", [0]), b("+Inf", [0])]), [{ op: "histogram_quantile", q: 0.5 }])
          .series[0]!,
      ),
    ).toEqual([null]);
    expect(
      vals(
        runMetric(h([b("1", [5]), b("5", [9])]), [{ op: "histogram_quantile", q: 0.5 }]).series[0]!,
      ),
    ).toEqual([null]);
    expect(
      vals(runMetric(h([b("+Inf", [5])]), [{ op: "histogram_quantile", q: 0.5 }]).series[0]!),
    ).toEqual([null]);
    expect(
      vals(
        runMetric(h([b("1", [null]), b("+Inf", [null])]), [{ op: "histogram_quantile", q: 0.5 }])
          .series[0]!,
      ),
    ).toEqual([null]);
    expect(
      runMetric(h([ser({ job: "a" }, [1])]), [{ op: "histogram_quantile", q: 0.5 }]).series,
    ).toEqual([]);
    expect(runMetric(h([]), [{ op: "histogram_quantile", q: 0.5 }]).series).toEqual([]);
  });
  it("non-monotonic counts are made monotonic", () => {
    const d = h([b("1", [10]), b("5", [8]), b("+Inf", [10])]);
    const v = vals(runMetric(d, [{ op: "histogram_quantile", q: 0.5 }]).series[0]!)[0];
    expect(v).toBe(0.5);
  });
  it("groups by `by` and sums the buckets of merged series", () => {
    const d = h([
      b("1", [5], { pod: "x" }),
      b("+Inf", [10], { pod: "x" }),
      b("1", [5], { pod: "y" }),
      b("+Inf", [10], { pod: "y" }),
    ]);
    const o = runMetric(d, [{ op: "histogram_quantile", q: 0.25, by: ["job"] }]);
    expect(o.series).toHaveLength(1);
    expect(o.series[0]?.labels).toEqual({ job: "a" });
    expect(vals(o.series[0]!)).toEqual([0.5]);
    const o2 = runMetric(d, [{ op: "histogram_quantile", q: 0.25 }]);
    expect(o2.series.map((s) => s.labels)).toEqual([
      { job: "a", pod: "x" },
      { job: "a", pod: "y" },
    ]);
  });
});

describe("percentile", () => {
  const d = met([
    ser({ a: "1" }, [1, 2, 3, 4, 5], 0, 1000),
    ser({ a: "2" }, [10, null, 30, 40, 50], 0, 1000),
  ]);
  it("without step: one point at the last timestamp (type 7)", () => {
    const o = runMetric(d, [{ op: "percentile", q: 0.5 }]);
    expect(o.series).toHaveLength(1);
    expect(o.series[0]?.points).toEqual([[4000, 5]]);
    expect(o.meta.type).toBe("gauge");
  });
  it("with step: epoch-aligned buckets, ts = bucket start", () => {
    const o = runMetric(d, [{ op: "percentile", q: 0, step: "2s" }]);
    expect(o.series[0]?.points).toEqual([
      [0, 1],
      [2000, 3],
      [4000, 5],
    ]);
    expect(o.meta.step).toBe(2000);
    const o1 = runMetric(d, [{ op: "percentile", q: 1, step: "2s" }]);
    expect(vals(o1.series[0]!)).toEqual([10, 40, 50]);
  });
  it("by groups series; all-null gives null; empty gives empty", () => {
    const o = runMetric(d, [{ op: "percentile", q: 0.5, by: ["a"] }]);
    expect(o.series.map((s) => s.labels)).toEqual([{ a: "1" }, { a: "2" }]);
    expect(
      runMetric(met([ser({}, [null, null])]), [{ op: "percentile", q: 0.5 }]).series[0]?.points,
    ).toEqual([[1000, null]]);
    expect(runMetric(met([]), [{ op: "percentile", q: 0.5 }]).series).toEqual([]);
  });
  it("single point", () => {
    expect(
      runMetric(met([ser({}, [7])]), [{ op: "percentile", q: 0.9 }]).series[0]?.points,
    ).toEqual([[0, 7]]);
  });
});

describe("topk / bottomk", () => {
  const d = met([
    ser({ n: "a" }, [1, 9, 1]),
    ser({ n: "b" }, [5, 5, 5]),
    ser({ n: "c" }, [2, 2, 8]),
    ser({ n: "d" }, [null, null, null]),
  ]);
  const names = (o: ReturnType<typeof runMetric>) => o.series.map((s) => s.labels["n"]);
  it("max / avg / last", () => {
    expect(names(runMetric(d, [{ op: "topk", k: 2, by: "max" }]))).toEqual(["a", "c"]);
    expect(names(runMetric(d, [{ op: "topk", k: 2, by: "avg" }]))).toEqual(["b", "c"]);
    expect(names(runMetric(d, [{ op: "topk", k: 1, by: "last" }]))).toEqual(["c"]);
    expect(names(runMetric(d, [{ op: "bottomk", k: 2, by: "max" }]))).toEqual(["b", "c"]);
  });
  it("last is the last non-null value", () => {
    const x = met([ser({ n: "a" }, [1, 7, null]), ser({ n: "b" }, [3, null, null])]);
    expect(names(runMetric(x, [{ op: "topk", k: 1, by: "last" }]))).toEqual(["a"]);
  });
  it("ties break by canonical label string; no-data series are excluded (D-41)", () => {
    const t = met([ser({ n: "z" }, [5]), ser({ n: "a" }, [5]), ser({ n: "m" }, [null])]);
    expect(names(runMetric(t, [{ op: "topk", k: 1, by: "max" }]))).toEqual(["a"]);
    expect(names(runMetric(t, [{ op: "bottomk", k: 1, by: "max" }]))).toEqual(["a"]);
    expect(names(runMetric(t, [{ op: "topk", k: 3, by: "max" }]))).toEqual(["a", "z"]);
  });
  it("k larger than series count and empty input", () => {
    expect(runMetric(d, [{ op: "topk", k: 100, by: "max" }]).series).toHaveLength(3);
    expect(runMetric(met([]), [{ op: "topk", k: 3, by: "max" }]).series).toEqual([]);
  });
});

describe("resample / window", () => {
  it("averages non-null values per epoch-aligned bucket; empty buckets have no point", () => {
    const d = met([ser({}, [1, 3, null, null, 5, 7], 500, 1000)]);
    const o = runMetric(d, [{ op: "resample", step: "2s" }]);
    expect(o.series[0]?.points).toEqual([
      [0, 2],
      [4000, 6],
    ]);
    expect(o.meta.step).toBe(2000);
    const g = runMetric(met([ser({}, [1, null, null, 4], 0, 1000)]), [
      { op: "resample", step: "1s" },
    ]);
    expect(g.series[0]?.points).toEqual([
      [0, 1],
      [3000, 4],
    ]);
  });
  it("empty and all-null", () => {
    expect(
      runMetric(met([ser({}, [null])]), [{ op: "resample", step: "1s" }]).series[0]?.points,
    ).toEqual([]);
    expect(runMetric(met([]), [{ op: "resample", step: "1s" }]).series).toEqual([]);
  });
  it("window keeps start <= t < end", () => {
    const d = met([ser({}, [1, 2, 3, 4], 0, 1000)]);
    const o = runMetric(d, [
      { op: "window", start: "1970-01-01T00:00:01Z", end: "1970-01-01T00:00:03Z" },
    ]);
    expect(o.series[0]?.points).toEqual([
      [1000, 2],
      [2000, 3],
    ]);
  });
});

describe("bucketize", () => {
  const d = met([ser({}, [1, 2, 3, 4]), ser({}, [5, 6, 7, 8])], "gauge", { unit: "ms" });
  it("linear cumulative buckets plus +Inf", () => {
    const o = runMetric(d, [{ op: "bucketize", buckets: 2 }]);
    expect(o.meta).toEqual({ type: "histogram", unit: "count" });
    expect(o.series.map((s) => s.labels["le"])).toEqual(["4.5", "8", "+Inf"]);
    expect(o.series[0]?.points[0]).toEqual([0, 1]);
    expect(vals(o.series[1]!)).toEqual([2, 2, 2, 2]);
    expect(vals(o.series[2]!)).toEqual([2, 2, 2, 2]);
    const o2 = runMetric(met([ser({}, [1, 8]), ser({}, [2, 3])]), [
      { op: "bucketize", buckets: 2 },
    ]);
    expect(vals(o2.series[0]!)).toEqual([2, 1]);
  });
  it("default 20 buckets", () => {
    expect(runMetric(d, [{ op: "bucketize" }]).series).toHaveLength(21);
  });
  it("log scale; falls back to linear when min <= 0", () => {
    const o = runMetric(met([ser({}, [1, 100])]), [{ op: "bucketize", buckets: 2, scale: "log" }]);
    expect(o.series.map((s) => s.labels["le"])).toEqual(["10", "100", "+Inf"]);
    const o2 = runMetric(met([ser({}, [0, 10])]), [{ op: "bucketize", buckets: 2, scale: "log" }]);
    expect(o2.series.map((s) => s.labels["le"])).toEqual(["5", "10", "+Inf"]);
  });
  it("hand-checked linear counts: [2,4,6,8,10] in 4 buckets", () => {
    const o = runMetric(met([ser({}, [2, 4, 6, 8, 10])]), [{ op: "bucketize", buckets: 4 }]);
    expect(o.series.map((s) => s.labels["le"])).toEqual(["4", "6", "8", "10", "+Inf"]);
    // one timestamp per point: each timestamp holds one value, so the counts are 0/1 per column
    expect(o.series.map((s) => vals(s))).toEqual([
      [1, 1, 0, 0, 0],
      [1, 1, 1, 0, 0],
      [1, 1, 1, 1, 0],
      [1, 1, 1, 1, 1],
      [1, 1, 1, 1, 1],
    ]);
  });
  it("hand-checked log counts: [1,10,100,1000] at one timestamp in 3 buckets", () => {
    const o = runMetric(met([ser({}, [1]), ser({}, [10]), ser({}, [100]), ser({}, [1000])]), [
      { op: "bucketize", buckets: 3, scale: "log" },
    ]);
    expect(o.series.map((s) => s.labels["le"])).toEqual(["10", "100", "1000", "+Inf"]);
    expect(o.series.map((s) => vals(s))).toEqual([[2], [3], [4], [4]]);
  });
  it("linear bounds keep the raw float when it is above the rounded text (Q05)", () => {
    const o = runMetric(met([ser({}, [0]), ser({}, [1 / 3]), ser({}, [2 / 3]), ser({}, [1])]), [
      { op: "bucketize", buckets: 3 },
    ]);
    expect(o.series.map((s) => s.labels["le"])).toEqual([
      "0.333333333333",
      "0.666666666667",
      "1",
      "+Inf",
    ]);
    expect(o.series.map((s) => vals(s))).toEqual([[2], [3], [4], [4]]);
  });
  it("negative linear range (Q05)", () => {
    const o = runMetric(met([ser({}, [-10]), ser({}, [-5]), ser({}, [0])]), [
      { op: "bucketize", buckets: 2 },
    ]);
    expect(o.series.map((s) => s.labels["le"])).toEqual(["-5", "0", "+Inf"]);
    expect(o.series.map((s) => vals(s))).toEqual([[2], [3], [3]]);
  });
  it("log scale with min <= 0 (zero or negative) falls back to linear (Q05)", () => {
    const o = runMetric(met([ser({}, [-1]), ser({}, [4])]), [
      { op: "bucketize", buckets: 2, scale: "log" },
    ]);
    expect(o.series.map((s) => s.labels["le"])).toEqual(["1.5", "4", "+Inf"]);
    expect(o.series.map((s) => vals(s))).toEqual([[1], [2], [2]]);
  });
  it("non-finite values are skipped: no RangeError, NaN never lands in +Inf (Q05)", () => {
    const o = runMetric(met([ser({}, [1]), ser({}, [NaN]), ser({}, [Infinity]), ser({}, [3])]), [
      { op: "bucketize", buckets: 2 },
    ]);
    expect(o.series.map((s) => s.labels["le"])).toEqual(["2", "3", "+Inf"]);
    expect(o.series.map((s) => vals(s))).toEqual([[1], [2], [2]]);
    expect(runMetric(met([ser({}, [NaN, -Infinity])]), [{ op: "bucketize" }]).series).toEqual([]);
  });
  it("no values gives no series; constant values collapse bounds", () => {
    expect(runMetric(met([ser({}, [null])]), [{ op: "bucketize" }]).series).toEqual([]);
    const o = runMetric(met([ser({}, [3, 3])]), [{ op: "bucketize", buckets: 4 }]);
    expect(o.series.map((s) => s.labels["le"])).toEqual(["3", "+Inf"]);
  });
});

describe("MT2 fixes (review round 1)", () => {
  it("topk by max does not overflow the stack on 200 000 points (Q01)", () => {
    const pts: Array<[number, number | null]> = [];
    for (let i = 0; i < 200_000; i++) pts.push([i, i]);
    const o = runMetric(met([{ labels: { n: "a" }, points: pts }]), [
      { op: "topk", k: 1, by: "max" },
    ]);
    expect(o.series).toHaveLength(1);
  });
  it("histogram_quantile: a null bucket makes the quantile null at that ts (Q06, D-40)", () => {
    const b = (le: string, vs: Array<number | null>) => ser({ le }, vs);
    const d = met([b("1", [10, null]), b("5", [20, 20]), b("+Inf", [20, 20])], "histogram");
    expect(vals(runMetric(d, [{ op: "histogram_quantile", q: 0.5 }]).series[0]!)).toEqual([
      1,
      null,
    ]);
  });
  it("parseLe: Inf spellings are case-insensitive; other non-numeric le are ignored (Q07)", () => {
    const b = (le: string, vs: Array<number | null>) => ser({ le }, vs);
    for (const inf of ["+Inf", "Inf", "inf", "+INF", "INF"]) {
      const d = met([b("1", [10]), b(inf, [10])], "histogram");
      expect(vals(runMetric(d, [{ op: "histogram_quantile", q: 0.5 }]).series[0]!)).toEqual([0.5]);
    }
    const d = met([b("1", [10]), b("-Inf", [3]), b("NaN", [4]), b("+Inf", [10])], "histogram");
    expect(vals(runMetric(d, [{ op: "histogram_quantile", q: 0.5 }]).series[0]!)).toEqual([0.5]);
  });
  it("bucketize dedups on the rounded value keeping the last duplicate; tiny span (Q08)", () => {
    const o = runMetric(met([ser({}, [1, 1 + 1e-14])]), [{ op: "bucketize", buckets: 4 }]);
    const les = o.series.map((s) => s.labels["le"]);
    expect(les).toEqual(["1", "+Inf"]);
    // the kept duplicate is the last one (the real max): both values are <= it
    expect(vals(o.series[0]!)).toEqual([1, 1]);
  });
  it("topk/bottomk exclude series without non-null data, ordered by score (Q11, D-41)", () => {
    const d = met([
      ser({ n: "z" }, [null]),
      ser({ n: "b" }, [1]),
      ser({ n: "a" }, [9]),
      ser({ n: "n" }, []),
    ]);
    const names = (o: ReturnType<typeof runMetric>) => o.series.map((s) => s.labels["n"]);
    expect(names(runMetric(d, [{ op: "topk", k: 10, by: "max" }]))).toEqual(["a", "b"]);
    expect(names(runMetric(d, [{ op: "bottomk", k: 10, by: "max" }]))).toEqual(["b", "a"]);
  });
  it("rate/increase skip pairs with dt <= 0 (D-43)", () => {
    const d = met([
      {
        labels: {},
        points: [
          [0, 1],
          [0, 5],
          [1000, 7],
        ],
      },
    ]);
    expect(runMetric(d, [{ op: "increase" }]).series[0]!.points).toEqual([[1000, 2]]);
  });
});
